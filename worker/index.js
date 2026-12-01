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
    if (url.pathname === "/health") {
      return Response.json({ ok: true, service: "raspisnoy-poker-realtime" });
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
  async fetch(request) {
    const url = new URL(request.url);
    const role = url.searchParams.get("role");
    const name = (url.searchParams.get("name") || "").trim().slice(0, 18);
    if (role !== "host" && role !== "join") return new Response("Invalid role", { status: 400 });
    if (!name) return new Response("Player name required", { status: 400 });

    let meta = await this.ctx.storage.get("meta");
    let assignedSeat = 0;
    if (role === "host") {
      if (meta && this.ctx.getWebSockets("host").length) {
        return new Response("Room already has a host", { status: 409 });
      }
      meta = {
        players: Array.from({ length: 4 }, (_, seat) => ({
          seat, name: seat === 0 ? name : "", online: seat === 0
        })),
        createdAt: meta?.createdAt || Date.now()
      };
      await this.ctx.storage.put("meta", meta);
    } else {
      if (!meta || !this.ctx.getWebSockets("host").length) {
        return new Response("Room not found or host is offline", { status: 404 });
      }
      // Allocate seats from live WebSocket connections, not only stored metadata.
      // A dropped connection may leave an old "online" flag in storage.
      const occupied = new Set(
        this.ctx.getWebSockets("player")
          .map((ws) => ws.deserializeAttachment()?.seat)
          .filter((seat) => Number.isInteger(seat) && seat >= 1 && seat <= 3)
      );
      for (let candidate = 1; candidate <= 3; candidate++) {
        if (meta.players?.[candidate]?.bot) occupied.add(candidate);
      }
      const seat = [1, 2, 3].find((candidate) => !occupied.has(candidate));
      if (seat === undefined) return new Response("Room is full", { status: 409 });
      assignedSeat = seat;
      meta.players[seat] = { seat, name, online: true };
      await this.ctx.storage.put("meta", meta);
    }

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    const seat = assignedSeat;
    this.ctx.acceptWebSocket(server, [role === "host" ? "host" : "player"]);
    server.serializeAttachment({ role, seat, name });
    // Confirm the room connection immediately; do not make room creation depend on a client hello round-trip.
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
