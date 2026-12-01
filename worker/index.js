import { DurableObject } from "cloudflare:workers";

const json = (value) => JSON.stringify(value);
const reply = (ws, value) => {
  try { ws.send(json(value)); } catch {}
};

function safeCode(value) {
  return /^[A-Z0-9]{6}$/.test(value || "");
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET, OPTIONS", "Access-Control-Allow-Headers": "Content-Type" };
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
    if (url.pathname === "/health") {
      return Response.json({ ok: true, service: "raspisnoy-poker-realtime" }, { headers: cors });
    }
    const check = url.pathname.match(/^\/check\/([A-Z0-9]{6})$/);
    if (check) {
      const id = env.GAME_ROOMS.idFromName(check[1]);
      const response = await env.GAME_ROOMS.get(id).fetch(new Request("https://room.internal/check"));
      const body = await response.text();
      return new Response(body, { status: response.status, headers: { ...cors, "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" } });
    }
    const match = url.pathname.match(/^\/room\/([A-Z0-9]{6})$/);
    if (!match) return new Response("Not found", { status: 404 });
    if (request.headers.get("Upgrade") !== "websocket") {
      return new Response("WebSocket upgrade required", { status: 426 });
    }
    const code = match[1];
    if (!safeCode(code)) return new Response("Invalid room code", { status: 400 });
    const id = env.GAME_ROOMS.idFromName(code);
    return env.GAME_ROOMS.get(id).fetch(request);
  }
};

export class GameRoom extends DurableObject {
  async withAdmissionLock(fn) {
    const previous = this.admissionQueue || Promise.resolve();
    let release;
    this.admissionQueue = new Promise((resolve) => { release = resolve; });
    await previous;
    try {
      return await fn();
    } finally {
      release();
    }
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === "/check") {
      const meta = await this.ctx.storage.get("meta");
      const hostOnline = this.ctx.getWebSockets("host").some((ws) => ws.readyState === WebSocket.OPEN);
      const players = this.ctx.getWebSockets("player").filter((ws) => ws.readyState === WebSocket.OPEN).length;
      const result = !meta ? { ok: false, reason: "Комната с таким кодом не найдена." } :
        !hostOnline ? { ok: false, reason: "Ведущий создал комнату, но сейчас не подключён к серверу." } :
        { ok: true, freeSeats: Math.max(0, 3 - players), message: "Комната доступна." };
      return Response.json(result, { headers: { "Cache-Control": "no-store" } });
    }
    const role = url.searchParams.get("role");
    const name = (url.searchParams.get("name") || "").trim().slice(0, 18);
    if (role !== "host" && role !== "join") return new Response("Invalid role", { status: 400 });
    if (!name) return new Response("Player name required", { status: 400 });

    let connection;
    try {
      connection = await this.withAdmissionLock(async () => {
      let meta = await this.ctx.storage.get("meta");
      let assignedSeat = 0;
      if (role === "host") {
        if (meta && this.ctx.getWebSockets("host").some((ws) => ws.readyState === WebSocket.OPEN)) {
          throw new Error("В этой комнате уже есть ведущий.");
        }
        meta = {
          players: Array.from({ length: 4 }, (_, seat) => ({
            seat, name: seat === 0 ? name : "", online: seat === 0
          })),
          createdAt: meta?.createdAt || Date.now()
        };
        await this.ctx.storage.put("meta", meta);
      } else {
        const hosts = this.ctx.getWebSockets("host").filter((ws) => ws.readyState === WebSocket.OPEN);
        if (!meta || !hosts.length) {
          throw new Error("Комната не найдена или ведущий не в сети.");
        }
        // Reserve seats under a per-room admission lock so simultaneous joins
        // cannot both receive the same seat.
        const occupied = new Set(
          this.ctx.getWebSockets("player")
            .filter((ws) => ws.readyState === WebSocket.OPEN)
            .map((ws) => ws.deserializeAttachment()?.seat)
            .filter((seat) => Number.isInteger(seat) && seat >= 1 && seat <= 3)
        );
        for (let candidate = 1; candidate <= 3; candidate++) {
          if (meta.players?.[candidate]?.bot) occupied.add(candidate);
        }
        const seat = [1, 2, 3].find((candidate) => !occupied.has(candidate));
        if (seat === undefined) throw new Error("В комнате нет свободных мест.");
        assignedSeat = seat;
        meta.players[seat] = { seat, name, online: true };
        await this.ctx.storage.put("meta", meta);
      }

      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair);
      const seat = assignedSeat;
      this.ctx.acceptWebSocket(server, [role === "host" ? "host" : "player"]);
      server.serializeAttachment({ role, seat, name });
      // The client confirms the WebSocket is open with a hello message.
      return { client, server, seat };
      });
    } catch (error) {
      const message = error?.message || "Не удалось подключиться к комнате.";
      const status = message.includes("уже есть ведущий") || message.includes("свободных мест") ? 409 :
        message.includes("не найдена") ? 404 : 400;
      return new Response(message, { status, headers: { "Content-Type": "text/plain; charset=utf-8" } });
    }
    const { client, server, seat } = connection;

    // Confirm admission immediately after the WebSocket is accepted.
    // Do not depend on a client "hello" frame arriving before the UI timeout.
    reply(server, { type: "connected", role, seat });
    const chat = await this.ctx.storage.get("chat") || [];
    reply(server, { type: "chat_history", messages: chat });
    if (role === "host") {
      const state = await this.ctx.storage.get("state");
      if (state) reply(server, { type: "restore_state", state });
    } else {
      const state = await this.ctx.storage.get("state");
      if (state) reply(server, { type: "view", view: this.viewFor(state, seat) });
      const host = this.ctx.getWebSockets("host")[0];
      if (host) reply(host, { type: "peer_joined", seat, name });
    }
    return new Response(null, { status: 101, webSocket: client });
  }

  viewFor(state, seat) {
    const view = structuredClone(state);
    view.hands = view.hands.map((hand, i) => i === seat ? hand : []);
    view.mySeat = seat;
    return view;
  }

  async webSocketMessage(ws, message) {
    const attachment = ws.deserializeAttachment() || {};
    let data;
    try {
      if (typeof message !== "string") return;
      data = JSON.parse(message);
    } catch { return; }

    if (data.type === "hello") {
      reply(ws, { type: "connected", role: attachment.role, seat: attachment.seat });
      return;
    }
    if (data.type === "chat_send") {
      const text = typeof data.text === "string" ? data.text.slice(0, 220).trim() : "";
      const allowedStickers = ["😂","🤣","🤡","🙈","🐒","🃏","🥳","💩"];
      const sticker = typeof data.sticker === "string" && allowedStickers.includes(data.sticker) ? data.sticker : "";
      if (!text && !sticker) return;
      const chat = await this.ctx.storage.get("chat") || [];
      const message = { id: crypto.randomUUID(), seat: attachment.seat, name: attachment.name || "Игрок", text, sticker, time: Date.now() };
      chat.push(message);
      while (chat.length > 100) chat.shift();
      await this.ctx.storage.put("chat", chat);
      const targets = [...this.ctx.getWebSockets("host"), ...this.ctx.getWebSockets("player")];
      for (const target of targets) if (target !== ws) reply(target, { type: "chat_message", message });
      return;
    }
    if (attachment.role === "host") {
      if (data.type === "state" && data.state) {
        await this.ctx.storage.put("state", data.state);
        const meta = await this.ctx.storage.get("meta");
        if (meta && Array.isArray(data.state.players)) {
          meta.players = data.state.players.map((p, seat) => ({
            seat, name: p?.name || "", online: !!p?.online, bot: !!p?.bot
          }));
          await this.ctx.storage.put("meta", meta);
        }
        for (const socket of this.ctx.getWebSockets("player")) {
          const info = socket.deserializeAttachment() || {};
          if (Number.isInteger(info.seat)) reply(socket, { type: "view", view: this.viewFor(data.state, info.seat) });
        }
      } else if (data.type === "host_message") {
        for (const socket of this.ctx.getWebSockets("player")) reply(socket, data.message);
      }
    } else if (attachment.role === "join" && data.type === "action") {
      const host = this.ctx.getWebSockets("host")[0];
      if (host) reply(host, { type: "action", seat: attachment.seat, action: data.action });
      else reply(ws, { type: "error", message: "Ведущий временно отключён." });
    }
  }

  async webSocketClose(ws) {
    const info = ws.deserializeAttachment() || {};
    if (info.role === "join" && Number.isInteger(info.seat)) {
      const meta = await this.ctx.storage.get("meta");
      if (meta?.players?.[info.seat]) {
        meta.players[info.seat] = { seat: info.seat, name: "", online: false };
        await this.ctx.storage.put("meta", meta);
      }
      const host = this.ctx.getWebSockets("host")[0];
      if (host) reply(host, { type: "peer_left", seat: info.seat });
    } else if (info.role === "host") {
      // The room snapshot remains stored; clients are told that the host went offline.
      for (const socket of this.ctx.getWebSockets("player")) {
        reply(socket, { type: "error", message: "Ведущий отключился. Комната сохранена, но игра приостановлена." });
      }
    }
  }

  async webSocketError(ws) {
    try { ws.close(1011, "WebSocket error"); } catch {}
  }
}
