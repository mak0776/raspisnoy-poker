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
    const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET, POST, OPTIONS", "Access-Control-Allow-Headers": "Content-Type" };
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
    if (url.pathname === "/rooms" && request.method === "GET") { const lobby = env.LOBBY.get(env.LOBBY.idFromName("public-rooms")); const response = await lobby.fetch("https://lobby.internal/list"); return new Response(await response.text(), { status: response.status, headers: { ...cors, "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" } }); }
    if (url.pathname === "/presence" && (request.method === "GET" || request.method === "POST")) {
      const lobby = env.LOBBY.get(env.LOBBY.idFromName("public-rooms"));
      const response = await lobby.fetch("https://lobby.internal/presence" + (request.method === "GET" ? "" : "?write=1"), { method: request.method, ...(request.method === "POST" ? { body: await request.text(), headers: { "Content-Type": "application/json" } } : {}) });
      return new Response(await response.text(), { status: response.status, headers: { ...cors, "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" } });
    }
    if (url.pathname === "/presence" && request.method === "GET") {
      const ids = await this.ctx.storage.get("registered_ids") || [];
      const onlineMap = await this.ctx.storage.get("online_map") || {};
      const now = Date.now(), active = Object.values(onlineMap).filter(v => v && now - v.lastSeen < 75000);
      return Response.json({ registered: ids.length, online: new Set(active.map(v => v.pid)).size }, { headers: { "Cache-Control": "no-store" } });
    }
    if (url.pathname === "/presence" && request.method === "POST") {
      const body = await request.json().catch(() => null);
      if (!body || !/^[a-f0-9-]{24,64}$/i.test(body.pid || "") || typeof body.name !== "string" || !body.name.trim()) return Response.json({ error: "Invalid presence" }, { status: 400 });
      const ids = await this.ctx.storage.get("registered_ids") || [];
      if (!ids.includes(body.pid)) { ids.push(body.pid); await this.ctx.storage.put("registered_ids", ids); }
      const onlineMap = await this.ctx.storage.get("online_map") || {};
      if (body.online === false) delete onlineMap[body.pid];
      else onlineMap[body.pid] = { pid: body.pid, name: body.name.trim().slice(0,18), lastSeen: Date.now() };
      await this.ctx.storage.put("online_map", onlineMap);
      return Response.json({ ok: true, registered: ids.length });
    }
    if (["/profile/save","/players/search","/friends","/friends/request","/friends/respond","/friends/remove","/friends/invite","/friends/invite/respond","/rating"].includes(url.pathname)) {
      const lobby = env.LOBBY.get(env.LOBBY.idFromName("public-rooms"));
      const response = await lobby.fetch("https://lobby.internal" + url.pathname + url.search, { method: request.method, ...(request.method === "POST" ? { body: await request.text(), headers: { "Content-Type": "application/json" } } : {}) });
      return new Response(await response.text(), { status: response.status, headers: { ...cors, "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" } });
    }
    if (url.pathname === "/profile" && request.method === "GET") {
      const lobby = env.LOBBY.get(env.LOBBY.idFromName("public-rooms"));
      const response = await lobby.fetch("https://lobby.internal/profile?pid=" + encodeURIComponent(url.searchParams.get("pid") || ""));
      return new Response(await response.text(), { status: response.status, headers: { ...cors, "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" } });
    }
    if (url.pathname === "/record" && request.method === "POST") {
      const lobby = env.LOBBY.get(env.LOBBY.idFromName("public-rooms"));
      const response = await lobby.fetch("https://lobby.internal/record", { method: "POST", body: await request.text(), headers: { "Content-Type": "application/json" } });
      return new Response(await response.text(), { status: response.status, headers: { ...cors, "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" } });
    }
    if (url.pathname === "/health") {
      return Response.json({ ok: true, service: "raspisnoy-poker-realtime" }, { headers: cors });
    }
    const check = url.pathname.match(/^\/check\/([A-Z0-9]{6})$/);
    if (check) {
      const id = env.GAME_ROOMS.idFromName(check[1]);
      const checkUrl = new URL("https://room.internal/check");
      const requestedPid = url.searchParams.get("pid") || "";
      if (requestedPid) checkUrl.searchParams.set("pid", requestedPid);
      const response = await env.GAME_ROOMS.get(id).fetch(new Request(checkUrl.toString()));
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
    // Register the joining profile before it appears at the table, so friend
    // requests can resolve every seated player's ID immediately.
    const joinUrl = new URL(request.url);
    const joinPid = joinUrl.searchParams.get("pid") || "";
    const joinName = joinUrl.searchParams.get("name") || "";
    if (/^[a-f0-9-]{24,64}$/i.test(joinPid) && joinName.trim().length >= 2) {
      try {
        const lobby = env.LOBBY.get(env.LOBBY.idFromName("public-rooms"));
        await lobby.fetch("https://lobby.internal/profile/save", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ pid: joinPid, name: joinName })
        });
      } catch (error) {
        console.warn("Could not register seated player profile:", error);
      }
    }
    const id = env.GAME_ROOMS.idFromName(code);
    return env.GAME_ROOMS.get(id).fetch(request);
  }
};

export class Lobby extends DurableObject {
  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === "/presence" && request.method === "GET") {
      const ids = await this.ctx.storage.get("registered_ids") || [];
      const onlineMap = await this.ctx.storage.get("online_map") || {};
      const now = Date.now();
      const active = Object.values(onlineMap).filter(v => v && now - v.lastSeen < 75000);
      return Response.json({ registered: ids.length, online: new Set(active.map(v => v.pid)).size }, { headers: { "Cache-Control": "no-store" } });
    }
    if (url.pathname === "/presence" && request.method === "POST") {
      const body = await request.json().catch(() => null);
      if (!body || !/^[a-f0-9-]{24,64}$/i.test(body.pid || "") || typeof body.name !== "string" || !body.name.trim()) return Response.json({ error: "Invalid presence" }, { status: 400 });
      const normalized = body.name.trim().slice(0,18).toLocaleLowerCase("ru-RU");
      for (const [key, value] of await this.ctx.storage.list({ prefix: "player:" })) {
        if (key !== "player:" + body.pid && value?.normalized === normalized) return Response.json({ error: "Этот ник уже занят. Выберите другой." }, { status: 409 });
      }
      const oldProfile = await this.ctx.storage.get("player:" + body.pid) || {};
      await this.ctx.storage.put("player:" + body.pid, { pid: body.pid, name: body.name.trim().slice(0,18), normalized, createdAt: oldProfile.createdAt || Date.now(), updatedAt: Date.now() });
      const ids = await this.ctx.storage.get("registered_ids") || [];
      if (!ids.includes(body.pid)) { ids.push(body.pid); await this.ctx.storage.put("registered_ids", ids); }
      const onlineMap = await this.ctx.storage.get("online_map") || {};
      if (body.online === false) delete onlineMap[body.pid];
      else onlineMap[body.pid] = { pid: body.pid, name: body.name.trim().slice(0,18), lastSeen: Date.now() };
      await this.ctx.storage.put("online_map", onlineMap);
      return Response.json({ ok: true, registered: ids.length });
    }
    if (url.pathname === "/profile/save" && request.method === "POST") {
      const body = await request.json().catch(() => null);
      const pid = body?.pid || "", name = String(body?.name || "").trim().slice(0,18);
      if (!/^[a-f0-9-]{24,64}$/i.test(pid) || name.length < 2) return Response.json({ error: "Ник должен содержать минимум 2 символа." }, { status: 400 });
      const normalized = name.toLocaleLowerCase("ru-RU");
      for (const [key, value] of await this.ctx.storage.list({ prefix: "player:" })) {
        if (key !== "player:" + pid && String(value?.normalized || "") === normalized) return Response.json({ error: "Этот ник уже занят. Выберите другой." }, { status: 409 });
      }
      const old = await this.ctx.storage.get("player:" + pid) || {};
      await this.ctx.storage.put("player:" + pid, { pid, name, normalized, createdAt: old.createdAt || Date.now(), updatedAt: Date.now() });
      return Response.json({ ok: true, name });
    }
    if (url.pathname === "/players/search" && request.method === "GET") {
      const q = String(url.searchParams.get("q") || "").trim().toLocaleLowerCase("ru-RU"), pid = url.searchParams.get("pid") || "";
      if (q.length < 2 || !/^[a-f0-9-]{24,64}$/i.test(pid)) return Response.json({ players: [] });
      const mine = new Set(await this.ctx.storage.get("friends:" + pid) || []);
      const outgoing = new Set(await this.ctx.storage.get("outgoing:" + pid) || []);
      const incoming = new Set((await this.ctx.storage.get("requests:" + pid) || []).map(x => x.pid));
      const onlineMap = await this.ctx.storage.get("online_map") || {};
      const all = await this.ctx.storage.list({ prefix: "player:" });
      const players = [];
      for (const [, p] of all) if (p?.pid !== pid && p?.normalized?.includes(q)) {
        players.push({ pid: p.pid, name: p.name, friend: mine.has(p.pid), outgoing: outgoing.has(p.pid), incoming: incoming.has(p.pid), online: !!(onlineMap[p.pid] && Date.now()-onlineMap[p.pid].lastSeen<75000) });
      }
      players.sort((a,b)=>(Number(b.online)-Number(a.online))||a.name.localeCompare(b.name,"ru"));
      return Response.json({ players: players.slice(0,20) }, { headers: { "Cache-Control": "no-store" } });
    }
    if (url.pathname === "/friends" && request.method === "GET") {
      const pid = url.searchParams.get("pid") || "";
      if (!/^[a-f0-9-]{24,64}$/i.test(pid)) return Response.json({ error: "Профиль не найден." }, { status: 400 });
      const ids = await this.ctx.storage.get("friends:" + pid) || [], reqs = await this.ctx.storage.get("requests:" + pid) || [], invites = (await this.ctx.storage.get("invites:" + pid) || []).filter(x=>x.expiresAt>Date.now()), onlineMap = await this.ctx.storage.get("online_map") || {};
      const friends = [];
      for (const id of ids) { const p = await this.ctx.storage.get("player:" + id); if (p) friends.push({ pid:id, name:p.name, online:!!(onlineMap[id] && Date.now()-onlineMap[id].lastSeen<75000) }); }
      const requests = [];
      for (const r of reqs) { const p = await this.ctx.storage.get("player:" + r.pid); if (p) requests.push({ pid:r.pid, name:p.name }); }
      const invitations=[]; for (const inv of invites) { const sender=await this.ctx.storage.get("player:"+inv.fromPid); if(sender) invitations.push({id:inv.id,pid:inv.fromPid,name:sender.name,code:inv.code,expiresAt:inv.expiresAt}); } await this.ctx.storage.put("invites:"+pid,invites); return Response.json({ friends, requests, invitations }, { headers: { "Cache-Control": "no-store" } });
    }
    if (url.pathname === "/friends/invite" && request.method === "POST") { const body=await request.json().catch(()=>null),pid=body?.pid||"",target=body?.targetPid||"",code=String(body?.code||"").toUpperCase(); if(!/^[a-f0-9-]{24,64}$/i.test(pid)||!/^[a-f0-9-]{24,64}$/i.test(target)||pid===target||!/^[A-Z0-9]{6}$/.test(code)) return Response.json({error:"Некорректное приглашение."},{status:400}); const mine=new Set(await this.ctx.storage.get("friends:"+pid)||[]); if(!mine.has(target)) return Response.json({error:"Приглашать можно только друзей."},{status:403}); const sender=await this.ctx.storage.get("player:"+pid),recipient=await this.ctx.storage.get("player:"+target); if(!sender||!recipient)return Response.json({error:"Игрок не найден."},{status:404}); const key="invites:"+target,items=(await this.ctx.storage.get(key)||[]).filter(x=>x.expiresAt>Date.now()&&!(x.fromPid===pid&&x.code===code)); items.push({id:crypto.randomUUID(),fromPid:pid,code,createdAt:Date.now(),expiresAt:Date.now()+10*60*1000}); await this.ctx.storage.put(key,items.slice(-20)); return Response.json({ok:true}); }
    if (url.pathname === "/friends/invite/respond" && request.method === "POST") { const body=await request.json().catch(()=>null),pid=body?.pid||"",id=body?.inviteId||""; if(!/^[a-f0-9-]{24,64}$/i.test(pid)||typeof id!=="string")return Response.json({error:"Некорректное приглашение."},{status:400}); const key="invites:"+pid,items=await this.ctx.storage.get(key)||[],inv=items.find(x=>x.id===id&&x.expiresAt>Date.now()); if(!inv)return Response.json({error:"Приглашение истекло или уже недоступно."},{status:404}); await this.ctx.storage.put(key,items.filter(x=>x.id!==id)); return Response.json(body.accept===true?{ok:true,code:inv.code}:{ok:true}); }
    if (["/friends/request","/friends/respond","/friends/remove"].includes(url.pathname) && request.method === "POST") {
      const body = await request.json().catch(() => null), pid = body?.pid || "", target = body?.targetPid || body?.fromPid || "";
      if (!/^[a-f0-9-]{24,64}$/i.test(pid) || !/^[a-f0-9-]{24,64}$/i.test(target) || pid === target) return Response.json({ error: "Некорректный игрок." }, { status: 400 });
      let me = await this.ctx.storage.get("player:" + pid), other = await this.ctx.storage.get("player:" + target);
      // Register seated players whose permanent IDs exist before their social profiles.
      const ownName = String(body?.name || "").trim().slice(0,18);
      const targetName = String(body?.targetName || "").trim().slice(0,18);
      if (!me && ownName.length >= 2) {
        me = { pid, name: ownName, normalized: ownName.toLocaleLowerCase("ru-RU"), createdAt: Date.now(), updatedAt: Date.now() };
        await this.ctx.storage.put("player:" + pid, me);
      }
      if (!other && targetName.length >= 2) {
        other = { pid: target, name: targetName, normalized: targetName.toLocaleLowerCase("ru-RU"), createdAt: Date.now(), updatedAt: Date.now() };
        await this.ctx.storage.put("player:" + target, other);
      }
      if (!me || !other) return Response.json({ error: "Не удалось найти профиль игрока. Попросите обоих игроков сохранить профиль и повторите попытку." }, { status: 404 });
      const myFriends = new Set(await this.ctx.storage.get("friends:" + pid) || []), theirFriends = new Set(await this.ctx.storage.get("friends:" + target) || []);
      if (url.pathname === "/friends/request") {
        if (myFriends.has(target)) return Response.json({ error: "Игрок уже в друзьях." }, { status: 409 });
        const outgoing = new Set(await this.ctx.storage.get("outgoing:" + pid) || []);
        if (outgoing.has(target)) return Response.json({ error: "Заявка уже отправлена." }, { status: 409 });
        const incoming = await this.ctx.storage.get("requests:" + target) || [];
        if (incoming.some(x=>x.pid===pid)) return Response.json({ error: "Заявка уже отправлена." }, { status: 409 });
        incoming.push({ pid, createdAt: Date.now() }); outgoing.add(target);
        await this.ctx.storage.put("requests:" + target, incoming); await this.ctx.storage.put("outgoing:" + pid, [...outgoing]);
        return Response.json({ ok:true });
      }
      if (url.pathname === "/friends/respond") {
        const incoming = await this.ctx.storage.get("requests:" + pid) || [], found = incoming.some(x=>x.pid===target);
        if (!found) return Response.json({ error: "Заявка уже недоступна." }, { status: 404 });
        await this.ctx.storage.put("requests:" + pid, incoming.filter(x=>x.pid!==target));
        const outgoing = new Set(await this.ctx.storage.get("outgoing:" + target) || []); outgoing.delete(pid); await this.ctx.storage.put("outgoing:" + target,[...outgoing]);
        if (body.accept === true) { myFriends.add(target); theirFriends.add(pid); await this.ctx.storage.put("friends:" + pid,[...myFriends]); await this.ctx.storage.put("friends:" + target,[...theirFriends]); }
        return Response.json({ ok:true });
      }
      myFriends.delete(target); theirFriends.delete(pid); await this.ctx.storage.put("friends:" + pid,[...myFriends]); await this.ctx.storage.put("friends:" + target,[...theirFriends]);
      return Response.json({ ok:true });
    }
    if (url.pathname === "/profile" && request.method === "GET") {
      const pid = new URL(request.url).searchParams.get("pid") || "";
      if (!/^[a-f0-9-]{24,64}$/i.test(pid)) return Response.json({ error: "Invalid profile" }, { status: 400 });
      const stats = await this.ctx.storage.get("profile:" + pid) || { games: 0, wins: 0, losses: 0, draws: 0, pointsWon: 0, pointsLost: 0, netPoints: 0 };
      return Response.json(stats, { headers: { "Cache-Control": "no-store" } });
    }
    if (url.pathname === "/rating" && request.method === "GET") {
      const pid = url.searchParams.get("pid") || "";
      if (!/^[a-f0-9-]{24,64}$/i.test(pid)) return Response.json({ error: "Профиль не найден." }, { status: 400 });
      const ids = [...new Set([...(await this.ctx.storage.get("friends:" + pid) || []), pid])];
      const players = [];
      for (const id of ids) {
        const profile = await this.ctx.storage.get("player:" + id);
        if (!profile) continue;
        const stats = await this.ctx.storage.get("profile:" + id) || {};
        players.push({ pid: id, name: profile.name || stats.playerName || "Игрок", rating: Math.max(0, Math.trunc(Number(stats.ratingPoints) || 0)), isMe: id === pid });
      }
      players.sort((a,b) => b.rating-a.rating || (a.isMe?-1:b.isMe?1:0) || a.name.localeCompare(b.name,"ru"));
      return Response.json({ players }, { headers: { "Cache-Control": "no-store" } });
    }
    if (url.pathname === "/record" && request.method === "POST") {
      const body = await request.json().catch(() => null);
      if (!body || typeof body.gameId !== "string" || !Array.isArray(body.players)) return Response.json({ error: "Invalid result" }, { status: 400 });
      const clean = body.players.filter(p => p && /^[a-f0-9-]{24,64}$/i.test(p.id || "") && Number.isFinite(Number(p.score)));
      if (!clean.length || clean.length > 4) return Response.json({ error: "Invalid players" }, { status: 400 });
      const max = Math.max(...clean.map(p => Number(p.score)));
      const tied = clean.filter(p => Number(p.score) === max).length > 1;
      for (const p of clean) {
        const key = "profile:" + p.id;
        const stats = await this.ctx.storage.get(key) || { games: 0, wins: 0, losses: 0, draws: 0, pointsWon: 0, pointsLost: 0, netPoints: 0, recentGames: [], ratingPoints: 0, ratingGames: [] };
        const score = Math.trunc(Number(p.score));
        const submittedPlace = Number(p.place);
        const place = Number.isInteger(submittedPlace) && submittedPlace >= 1 && submittedPlace <= 4 ? submittedPlace : 1 + clean.filter(other => Number(other.score) > Number(p.score)).length;
        const award = [50,30,10,0][Math.min(3,place-1)];
        const ratingGames = stats.ratingGames || [];
        if (!ratingGames.includes(body.gameId)) {
          stats.ratingPoints = Math.max(0, Math.trunc(Number(stats.ratingPoints) || 0)) + award;
          stats.ratingGames = [...ratingGames, body.gameId];
        }
        if (!(stats.recentGames || []).includes(body.gameId)) {
          stats.games++;
          if (score === max && tied) stats.draws++;
          else if (score === max) stats.wins++;
          else stats.losses++;
          stats.pointsWon += Math.max(0, score);
          stats.pointsLost += Math.max(0, -score);
          stats.netPoints += score;
          stats.recentGames = [...(stats.recentGames || []), body.gameId].slice(-100);
        }
        stats.playerName = String(p.name || "Игрок").slice(0, 18);
        await this.ctx.storage.put(key, stats);
      }
      return Response.json({ ok: true });
    }
    if (url.pathname === "/list") {
      const entries = await this.ctx.storage.list({ prefix: "room:" });
      const rooms = []; const now = Date.now();
      for (const [key, room] of entries) { if (!room || now - (room.updatedAt || 0) > 90000) { await this.ctx.storage.delete(key); continue; } rooms.push(room); }
      rooms.sort((a,b) => (b.createdAt || 0) - (a.createdAt || 0));
      return Response.json({ rooms }, { headers: { "Cache-Control": "no-store" } });
    }
    if (request.method !== "POST") return new Response("Method not allowed", { status: 405 });
    const body = await request.json().catch(() => null);
    if (!body || !safeCode(body.code)) return new Response("Invalid room", { status: 400 });
    if (url.pathname === "/upsert") { await this.ctx.storage.put("room:" + body.code, body); return Response.json({ok:true}); }
    if (url.pathname === "/remove") { await this.ctx.storage.delete("room:" + body.code); return Response.json({ok:true}); }
    return new Response("Not found", { status: 404 });
  }
}

export class GameRoom extends DurableObject {
  constructor(ctx, env) { super(ctx, env); this.env = env; }
  async updateDirectory(meta, state) {
    if (!meta?.code) return;
    const players = state?.players || meta.players || [];
    const phase = state?.phase || meta.phase || "lobby";
    const online = players.filter(p => p?.name && (p.online || p.bot)).length;
    const freeSeats = players.slice(1).filter(p => !p?.name).length;
    const room = { code: meta.code, owner: players[0]?.name || meta.owner || "Ведущий", mode: Number.isInteger(state?.mode) ? state.mode : (Number.isInteger(meta.mode) ? meta.mode : 0), phase, players: Math.max(1, online), freeSeats, joinable: phase === "lobby" && freeSeats > 0, createdAt: meta.createdAt || Date.now(), updatedAt: Date.now() };
    const lobby = this.env.LOBBY.get(this.env.LOBBY.idFromName("public-rooms"));
    await lobby.fetch("https://lobby.internal/upsert", { method: "POST", body: JSON.stringify(room) });
  }
  async removeDirectory(code) {
    if (!code) return;
    const lobby = this.env.LOBBY.get(this.env.LOBBY.idFromName("public-rooms"));
    await lobby.fetch("https://lobby.internal/remove", { method: "POST", body: JSON.stringify({ code }) });
  }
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
      const state = await this.ctx.storage.get("state");
      const hostOnline = this.ctx.getWebSockets("host").some((ws) => ws.readyState === WebSocket.OPEN);
      const players = this.ctx.getWebSockets("player").filter((ws) => ws.readyState === WebSocket.OPEN).length;
      const requestedPid = url.searchParams.get("pid") || "";
      const returningPlayer = !!requestedPid && (meta?.players || []).some((p) => p?.playerId === requestedPid);
      const result = !meta ? { ok: false, reason: "Комната с таким кодом не найдена." } :
        !hostOnline && !returningPlayer ? { ok: false, reason: "Ведущий временно не подключён. Повторите вход через несколько секунд." } :
        !returningPlayer && state?.phase && state.phase !== "lobby" ? { ok: false, reason: "Игра уже началась. Вернуться может только прежний игрок." } :
        !returningPlayer && players >= 3 ? { ok: false, reason: "В комнате уже нет свободных мест." } :
        { ok: true, returningPlayer, freeSeats: Math.max(0, 3 - players), message: returningPlayer ? "Возвращение в комнату разрешено." : "Комната доступна." };
      return Response.json(result, { headers: { "Cache-Control": "no-store" } });
    }
    const role = url.searchParams.get("role");
    const takeover = url.searchParams.get("takeover") === "1";
    const name = (url.searchParams.get("name") || "").trim().slice(0, 18);
    const allowedAvatars = ["😀","😎","🤠","🥷","🦊","🐼","🐯","🐸","🐵","👑","🃏","🐺"];
    const requestedAvatar = url.searchParams.get("avatar") || "";
    const photoAvatar = /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(requestedAvatar) && requestedAvatar.length <= 15000;
    const avatar = photoAvatar ? requestedAvatar : (allowedAvatars.includes(requestedAvatar) ? requestedAvatar : "😀");
    const playerId = (url.searchParams.get("pid") || "").slice(0, 64);
    if (!/^[a-f0-9-]{24,64}$/i.test(playerId)) return new Response("Invalid player profile", { status: 400 });
    if (role !== "host" && role !== "join") return new Response("Invalid role", { status: 400 });
    if (!name) return new Response("Player name required", { status: 400 });

    let connection;
    let returningPlayer = false;
    try {
      connection = await this.withAdmissionLock(async () => {
      let meta = await this.ctx.storage.get("meta");
      let assignedSeat = 0;
      if (role === "host") {
        if (this.ctx.getWebSockets("host").some((ws) => ws.readyState === WebSocket.OPEN)) throw new Error("В этой комнате уже есть ведущий.");
        if (takeover) {
          if (!meta) throw new Error("Сохранённая комната не найдена.");
          const state = await this.ctx.storage.get("state");
          if (!state) throw new Error("Состояние партии ещё не сохранено.");
          assignedSeat = (meta.players || []).findIndex((p) => p?.playerId === playerId);
          if (assignedSeat < 0) throw new Error("Ваш профиль не найден среди игроков этой партии.");
          meta.players[assignedSeat] = { ...meta.players[assignedSeat], seat: assignedSeat, name, avatar, playerId, online: true, bot: false };
          meta.owner = name;
          state.hostSeat = assignedSeat;
          await this.ctx.storage.put("state", state);
          await this.ctx.storage.put("meta", meta);
          for (const oldSocket of this.ctx.getWebSockets("player")) {
            const oldInfo = oldSocket.deserializeAttachment() || {};
            if (oldInfo.seat === assignedSeat) { try { oldSocket.serializeAttachment({ ...oldInfo, replaced: true }); oldSocket.close(4001, "Promoted to host"); } catch {} }
          }
        } else {
          meta = {
            players: Array.from({ length: 4 }, (_, seat) => ({
              seat, name: seat === 0 ? name : "", avatar: seat === 0 ? avatar : "😀", playerId: seat === 0 ? playerId : "", online: seat === 0
            })),
            createdAt: meta?.createdAt || Date.now(), code: url.pathname.split("/").pop(), owner: name
          };
          await this.ctx.storage.put("meta", meta);
        }
      } else {
        const hosts = this.ctx.getWebSockets("host").filter((ws) => ws.readyState === WebSocket.OPEN);
        if (!meta || (!hosts.length && !(meta.players || []).some((p) => p?.playerId === playerId))) {
          throw new Error("Комната не найдена или ваш профиль не найден в сохранённой партии.");
        }
        const currentState = await this.ctx.storage.get("state");
        const returningSeat = (meta.players || []).findIndex((p) => p?.playerId === playerId);
        if (returningSeat >= 0) {
          returningPlayer = true;
          assignedSeat = returningSeat;
          for (const oldSocket of this.ctx.getWebSockets("player")) {
            const oldInfo = oldSocket.deserializeAttachment() || {};
            if (oldInfo.seat === returningSeat) { try { oldSocket.serializeAttachment({ ...oldInfo, replaced: true }); oldSocket.close(4001, "Reconnected on another device/tab"); } catch {} }
          }
          meta.players[returningSeat] = { ...meta.players[returningSeat], seat: returningSeat, name, avatar, playerId, online: true, bot: false };
          await this.ctx.storage.put("meta", meta);
          // Restore the human player in the authoritative snapshot immediately;
          // the host receives peer_reconnected below and broadcasts the same state.
          if (currentState?.players?.[returningSeat]) {
            currentState.players[returningSeat] = {
              ...currentState.players[returningSeat], seat: returningSeat, name, avatar, playerId, online: true, bot: false
            };
            await this.ctx.storage.put("state", currentState);
          }
        } else {
          if (currentState?.phase && currentState.phase !== "lobby") throw new Error("Игра уже началась. Войти во время партии может только игрок со своего сохранённого профиля.");
          const occupied = new Set(
            this.ctx.getWebSockets("player")
              .filter((ws) => ws.readyState === WebSocket.OPEN)
              .map((ws) => ws.deserializeAttachment()?.seat)
              .filter((seat) => Number.isInteger(seat) && seat >= 1 && seat <= 3)
          );
          // A seat is occupied only while its player has an active socket.
          // Stored names may belong to disconnected players or auto-filled bots;
          // counting those stale records prevents a new fourth player from joining.
          const seat = [1, 2, 3].find((candidate) => !occupied.has(candidate));
          if (seat === undefined) throw new Error("В комнате нет свободных мест.");
          assignedSeat = seat;
          meta.players[seat] = { seat, name, avatar, playerId, online: true, bot: false };
          await this.ctx.storage.put("meta", meta);
        }
      }

      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair);
      const seat = assignedSeat;
      this.ctx.acceptWebSocket(server, [role === "host" ? "host" : "player"]);
      server.serializeAttachment({ role, seat, name, avatar, playerId });
      // The client confirms the WebSocket is open with a hello message.
      return { client, server, seat };
      });
    } catch (error) {
      const message = error?.message || "Не удалось подключиться к комнате.";
      const status = message.includes("уже есть ведущий") || message.includes("свободных мест") || message.includes("началась") ? 409 :
        message.includes("не найдена") ? 404 : 400;
      return new Response(message, { status, headers: { "Content-Type": "text/plain; charset=utf-8" } });
    }
    const { client, server, seat } = connection;
    if (role === "host") await this.updateDirectory(await this.ctx.storage.get("meta"), await this.ctx.storage.get("state"));

    // Confirm admission immediately after the WebSocket is accepted.
    // Do not depend on a client "hello" frame arriving before the UI timeout.
    reply(server, { type: "connected", role, seat });
    const chat = await this.ctx.storage.get("chat") || [];
    reply(server, { type: "chat_history", messages: chat });
    const gifts = await this.ctx.storage.get("gifts") || {};
    const activeGifts = Object.fromEntries(Object.entries(gifts).filter(([, gift]) => gift?.expiresAt > Date.now()));
    await this.ctx.storage.put("gifts", activeGifts);
    if (Object.keys(activeGifts).length) reply(server, { type: "gift_state", gifts: activeGifts });
    if (role === "host") {
      const state = await this.ctx.storage.get("state");
      if (state) reply(server, { type: "restore_state", state, seat });
    } else {
      const state = await this.ctx.storage.get("state");
      if (state) reply(server, { type: "view", view: this.viewFor(state, seat) });
      const host = this.ctx.getWebSockets("host")[0];
      if (host) reply(host, { type: returningPlayer ? "peer_reconnected" : "peer_joined", seat, name, avatar, playerId });
      else {
        const candidates = this.ctx.getWebSockets("player").filter((candidate) => candidate.readyState === WebSocket.OPEN).sort((a,b) => (a.deserializeAttachment()?.seat ?? 99) - (b.deserializeAttachment()?.seat ?? 99));
        if (candidates[0]) reply(candidates[0], { type: "takeover_offer" });
      }
    }
    return new Response(null, { status: 101, webSocket: client });
  }

  viewFor(state, seat) {
    const view = structuredClone(state);
    view.handCounts = (state.hands || []).map(hand => Array.isArray(hand) ? hand.length : 0);
    view.hands = (state.hands || []).map((hand, i) => i === seat ? hand : []);
    if (view.turn !== seat) view.darkPeek = null;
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
    // Joiners can request an authoritative snapshot if a mobile WebView misses a pushed frame.
    if (data.type === "sync_state" && attachment.role === "join") {
      // Serialize snapshots in the same queue as host updates. A resync that
      // overlaps a start/turn update must never deliver an older lobby view
      // after the newer game view has already been broadcast.
      this.stateQueue = (this.stateQueue || Promise.resolve()).then(async () => {
        const current = await this.ctx.storage.get("state");
        if (current) {
          const view = this.viewFor(current, attachment.seat);
          reply(ws, { type: "view", view });
          if (current.phase !== "lobby") reply(ws, { type: "game_started", view });
        }
      }).catch(error => console.error("Room state sync failed:", error));
      await this.stateQueue;
      return;
    }
    if (data.type === "chat_send") {
      const text = typeof data.text === "string" ? data.text.slice(0, 220).trim() : "";
      const allowedStickers = ["😂","🤣","🤡","🙈","🐒","🃏","🥳","💩"];
      const sticker = typeof data.sticker === "string" && allowedStickers.includes(data.sticker) ? data.sticker : "";
      const audio = typeof data.audio === "string" && /^data:audio\/(webm|ogg|mp4);base64,/.test(data.audio) && data.audio.length <= 260000 ? data.audio : "";
      if (!text && !sticker && !audio) return;
      const chat = await this.ctx.storage.get("chat") || [];
      const message = { id: crypto.randomUUID(), seat: attachment.seat, name: attachment.name || "Игрок", avatar: attachment.avatar || "😀", text, sticker, audio, time: Date.now() };
      chat.push(message);
      while (chat.length > 100 || JSON.stringify(chat).length > 2200000) chat.shift();
      await this.ctx.storage.put("chat", chat);
      const targets = [...this.ctx.getWebSockets("host"), ...this.ctx.getWebSockets("player")];
      for (const target of targets) { if (target.readyState === WebSocket.OPEN) reply(target, { type: "chat_message", message }); }
      return;
    }
    if (attachment.role === "host" && data.type === "heartbeat") {
      const meta = await this.ctx.storage.get("meta");
      if (meta) await this.updateDirectory(meta, await this.ctx.storage.get("state"));
      return;
    }
    if (attachment.role === "host") {
      if (data.type === "state" && data.state) {
        // Serialize host state updates. Durable Object websocket callbacks can
        // overlap while awaiting storage/network I/O; without a queue an older
        // update can be delivered after a newer turn and leave clients stale.
        const nextState = structuredClone(data.state);
        nextState.hostSeat = attachment.seat;
        // Preserve player identities in the authoritative state. They are needed
        // for reconnecting to the same seat and for sending friend requests.
        const storedMeta = await this.ctx.storage.get("meta");
        if (Array.isArray(nextState.players) && Array.isArray(storedMeta?.players)) {
          nextState.players = nextState.players.map((player, seat) => ({
            ...player,
            playerId: player?.playerId || storedMeta.players[seat]?.playerId || ""
          }));
        }
        this.stateQueue = (this.stateQueue || Promise.resolve()).then(async () => {
          await this.ctx.storage.put("state", nextState);
          reply(ws, { type: "state_saved", phase: nextState.phase, turn: nextState.turn, trickCount: nextState.trick?.length || 0, playerIds: nextState.players.map(p => p?.playerId || "") });
          // Deliver the turn/card update immediately, before the optional
          // public-room directory refresh can delay the other players.
          // Player sockets are registered with the Durable Object tag "player".
          // Use that authoritative tag for state delivery instead of relying on
          // attachment.role, which can differ on restored/reconnected sockets.
          // Route state to every connected joiner by its serialized role.
          // This avoids relying on Durable Object tag lookup for gameplay delivery.
          for (const socket of this.ctx.getWebSockets()) {
            if (socket.readyState !== WebSocket.OPEN) continue;
            const info = socket.deserializeAttachment() || {};
            if (info.role !== "join" || !Number.isInteger(info.seat)) continue;
            const view = this.viewFor(nextState, info.seat);
            reply(socket, { type: "view", view });
            if (nextState.phase !== "lobby") reply(socket, { type: "game_started", view });
          }
          const meta = await this.ctx.storage.get("meta");
          if (meta && Array.isArray(nextState.players)) {
            meta.players = nextState.players.map((p, seat) => ({
              seat, name: p?.name || "", avatar: p?.avatar || "😀", playerId: p?.playerId || meta.players?.[seat]?.playerId || "", online: !!p?.online, bot: !!p?.bot
            }));
            meta.mode = nextState.mode; meta.phase = nextState.phase;
            await this.ctx.storage.put("meta", meta);
            await this.updateDirectory(meta, nextState);
          }
        }).catch((error) => console.error("Room state broadcast failed:", error));
        await this.stateQueue;
      } else if (data.type === "host_message") {
        const message = data.message;
        if (message?.type === "table_reaction" && message.kind === "hookah" && Number.isInteger(message.to) && message.to >= 0 && message.to < 4) {
          const gifts = await this.ctx.storage.get("gifts") || {};
          const gift = { from: Number.isInteger(message.from) ? message.from : 0, to: message.to, kind: "hookah", expiresAt: Date.now() + 300000 };
          gifts[message.to] = gift;
          await this.ctx.storage.put("gifts", gifts);
          message.expiresAt = gift.expiresAt;
        }
        for (const socket of this.ctx.getWebSockets("player")) reply(socket, message);
      }
    } else if (data.type === "action" && attachment.role !== "host") {
      // Route every player action to the live host. Do not rely on the saved
      // hostSeat: it can be stale during reconnect/takeover and silently drop
      // a perfectly valid card click.
      const hosts = this.ctx.getWebSockets()
        .filter((candidate) => candidate.readyState === WebSocket.OPEN)
        .filter((candidate) => (candidate.deserializeAttachment() || {}).role === "host");
      if (hosts.length) {
        const actionMessage = { type: "action", seat: attachment.seat, action: data.action };
        for (const host of hosts) reply(host, actionMessage);
        reply(ws, { type: "action_forwarded" });
      } else {
        reply(ws, { type: "error", message: "Ведущий временно отключён. Переподключите комнату." });
      }
    }
  }

  async webSocketClose(ws) {
    const info = ws.deserializeAttachment() || {};
    if (info.role === "join" && !info.replaced && Number.isInteger(info.seat)) {
      const meta = await this.ctx.storage.get("meta");
      if (meta?.players?.[info.seat]) {
        meta.players[info.seat] = { ...meta.players[info.seat], seat: info.seat, online: false, bot: true };
        await this.ctx.storage.put("meta", meta);
      }
      const savedState = await this.ctx.storage.get("state");
      if (savedState?.players?.[info.seat]) {
        savedState.players[info.seat] = { ...savedState.players[info.seat], online: false, bot: true, ready: false };
        await this.ctx.storage.put("state", savedState);
      }
      if (meta) await this.updateDirectory(meta, savedState);
      const host = this.ctx.getWebSockets("host")[0];
      if (host) reply(host, { type: "peer_left", seat: info.seat });
    } else if (info.role === "host") {
      const meta = await this.ctx.storage.get("meta");
      const state = await this.ctx.storage.get("state");
      if (meta?.players?.[info.seat]) {
        meta.players[info.seat] = { ...meta.players[info.seat], online: false, bot: true };
        await this.ctx.storage.put("meta", meta);
      }
      if (state?.players?.[info.seat]) {
        state.players[info.seat] = { ...state.players[info.seat], online: false, bot: true, ready: false };
        state.hostSeat = -1;
        await this.ctx.storage.put("state", state);
      }
      if (meta) await this.updateDirectory(meta, state);
      const candidates = this.ctx.getWebSockets("player").filter((socket) => socket.readyState === WebSocket.OPEN).sort((a,b) => (a.deserializeAttachment()?.seat ?? 99) - (b.deserializeAttachment()?.seat ?? 99));
      if (candidates[0]) reply(candidates[0], { type: "takeover_offer" });
    }
  }

  async webSocketError(ws) {
    try { ws.close(1011, "WebSocket error"); } catch {}
  }
}

// Trigger Worker deployment for automatic host migration.
