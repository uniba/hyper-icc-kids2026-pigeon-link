// _internal/filter.ts
var RECEIVE_FILTERABLE_KEYS = [
  "type"
];
var SEND_FILTERABLE_KEYS = [
  "type"
];
var normalizeFilter = (filter) => {
  const sorted = {};
  Object.keys(filter).sort().forEach((k) => {
    sorted[k] = filter[k];
  });
  return JSON.stringify(sorted);
};
var generateSubsets = (items) => {
  const result = [];
  for (let i = 0; i < 1 << items.length; i++) {
    const subset = [];
    items.forEach((item, idx) => {
      if (i & 1 << idx) subset.push(item);
    });
    result.push(subset);
  }
  return result;
};

// types.ts
var isMessageBody = (x, seen = /* @__PURE__ */ new WeakSet()) => {
  if (x === null) return true;
  const t = typeof x;
  if (t === "string" || t === "number" || t === "boolean") return true;
  if (Array.isArray(x)) return x.every((v) => isMessageBody(v, seen));
  if (t === "object") {
    const o = x;
    if (seen.has(o)) return false;
    seen.add(o);
    for (const k in o) {
      if (!isMessageBody(o[k], seen)) return false;
    }
    return true;
  }
  return false;
};

// _internal/parseMessage.ts
var parseReceiveMessage = (message) => {
  const error = new Error(`Uncaught SyntaxError: ${String(message)} is not valid Message`);
  if (typeof message !== "object" || message === null) throw error;
  if (!("address" in message) || typeof message.address !== "string") {
    throw error;
  }
  if (!("from" in message) || typeof message.from !== "string") throw error;
  if (!("timestamp" in message) || typeof message.timestamp !== "number") {
    throw error;
  }
  if (!("to" in message) || !Array.isArray(message.to)) throw error;
  if (!message.to.every((to) => typeof to === "string")) throw error;
  if (!("type" in message) || typeof message.type !== "string") throw error;
  if (!("body" in message) || !isMessageBody(message.body)) throw error;
  return {
    address: message.address,
    from: message.from,
    to: message.to,
    timestamp: message.timestamp,
    type: message.type,
    body: message.body
  };
};

// _internal/MessageListenerRegistry.ts
var MessageListenerRegistry = class {
  baseEventName;
  target;
  map;
  constructor(baseEventName, target) {
    this.baseEventName = baseEventName;
    this.target = target;
    this.map = /* @__PURE__ */ new Map();
  }
  addString(type, handler, options) {
    const filter = type === "*" ? {} : {
      type
    };
    const eventName = `${this.baseEventName}:${normalizeFilter(filter)}`;
    const wrapped = this.register(handler, eventName);
    if (!wrapped) return;
    this.target.addEventListener(eventName, wrapped, options);
  }
  addRegExp(regex, handler) {
    const eventName = `${this.baseEventName}:{}`;
    const wrapped = this.register(handler, eventName, regex);
    if (!wrapped) return;
    this.target.addEventListener(eventName, wrapped);
  }
  removeString(type, handler, options) {
    const filter = type === "*" ? {} : {
      type
    };
    const eventName = `${this.baseEventName}:${normalizeFilter(filter)}`;
    this.unregister(eventName, handler, options);
  }
  removeRegExp(handler) {
    const eventName = `${this.baseEventName}:{}`;
    this.unregister(eventName, handler);
  }
  // Unregisters every wrapped listener this registry has added to the target.
  // Note: listeners registered with `capture: true` won't be matched here;
  // this is fine because capture has no meaning for our custom events on a
  // plain EventTarget (no DOM hierarchy).
  removeAll() {
    for (const typeMap of this.map.values()) {
      for (const [eventName, wrapped] of typeMap) {
        this.target.removeEventListener(eventName, wrapped);
      }
    }
    this.map.clear();
  }
  // Returns the wrapped listener to register, or null if the (handler, eventName)
  // pair is already registered (matches addEventListener semantics).
  register(handler, eventName, regex) {
    let typeMap = this.map.get(handler);
    if (!typeMap) {
      typeMap = /* @__PURE__ */ new Map();
      this.map.set(handler, typeMap);
    }
    if (typeMap.has(eventName)) return null;
    const baseEventName = this.baseEventName;
    const wrapped = (event) => {
      const message = event.detail;
      if (regex && !regex.test(message.type)) return;
      queueMicrotask(() => {
        try {
          handler(message);
        } catch (e) {
          console.error(`Error in ${baseEventName} handler:`, e);
        }
      });
    };
    typeMap.set(eventName, wrapped);
    return wrapped;
  }
  unregister(eventName, handler, options) {
    const typeMap = this.map.get(handler);
    if (!typeMap) return;
    const wrapped = typeMap.get(eventName);
    if (!wrapped) return;
    this.target.removeEventListener(eventName, wrapped, options);
    typeMap.delete(eventName);
    if (typeMap.size === 0) {
      this.map.delete(handler);
    }
  }
};

// Pigeon.ts
var RECONNECT_INITIAL_DELAY = 500;
var RECONNECT_MAX_DELAY = 3e4;
var RECONNECT_BACKOFF_FACTOR = 2;
var Pigeon = class {
  id;
  isConnected = false;
  socket;
  options;
  autoReconnect;
  autoReconnectMaxAttempts;
  destroyed = false;
  intentionalClose = false;
  reconnectAttempts = 0;
  reconnectTimer;
  socketAbort;
  events = new EventTarget();
  receiveListeners = new MessageListenerRegistry("pigeon:receive", this.events);
  sendListeners = new MessageListenerRegistry("pigeon:send", this.events);
  connectMap = /* @__PURE__ */ new Map();
  disconnectMap = /* @__PURE__ */ new Map();
  receiveBinaryMap = /* @__PURE__ */ new Map();
  constructor(pigeonOptions) {
    console.log("pigeon link v0.3.0-kids2026.2");
    this.options = pigeonOptions;
    const ar = pigeonOptions.autoReconnect;
    if (!ar) {
      this.autoReconnect = false;
      this.autoReconnectMaxAttempts = 0;
    } else {
      this.autoReconnect = true;
      this.autoReconnectMaxAttempts = (ar === true ? void 0 : ar.maxAttempts) ?? Infinity;
    }
    try {
      this.openSocket();
    } catch (e) {
      if (e instanceof Error) {
        throw e;
      }
      throw new Error("unknown error");
    }
    this.addReceiveMessageListener({
      type: "init"
    }, (message) => {
      if (message.from === "host") {
        this.id = message.body.id;
        this.isConnected = true;
        this.reconnectAttempts = 0;
        this.events.dispatchEvent(new CustomEvent("pigeon:connect"));
      }
    });
    this.addReceiveMessageListener({
      type: "ping"
    }, (message) => {
      this.pong([
        message.from
      ]);
    });
  }
  openSocket() {
    this.socketAbort?.abort();
    this.intentionalClose = false;
    this.socketAbort = new AbortController();
    const { signal } = this.socketAbort;
    const url = this.options.baseUrl + "?address=" + this.options.address + (this.options.staticId ? "&initas=" + encodeURIComponent(this.options.staticId) : "");
    this.socket = new WebSocket(url);
    this.socket.binaryType = "arraybuffer";
    this.socket.addEventListener("message", (e) => {
      if (typeof e.data !== "string") {
        this.dispatchReceiveBinary(e.data);
        return;
      }
      let message;
      try {
        const data = JSON.parse(e.data);
        message = parseReceiveMessage(data);
      } catch (err) {
        console.error("Pigeon: dropping malformed incoming message", err, e.data);
        return;
      }
      this.dispatchReceive(message);
    }, {
      signal
    });
    this.socket.addEventListener("close", (e) => {
      this.isConnected = false;
      if (this.destroyed) return;
      this.events.dispatchEvent(new CustomEvent("pigeon:disconnect", {
        detail: {
          code: e.code,
          reason: e.reason,
          wasClean: e.wasClean
        }
      }));
      if (this.intentionalClose) {
        this.intentionalClose = false;
        return;
      }
      this.scheduleReconnect();
    }, {
      signal
    });
    this.socket.addEventListener("error", () => {
      this.isConnected = false;
    }, {
      signal
    });
  }
  scheduleReconnect() {
    if (this.destroyed) return;
    if (!this.autoReconnect) return;
    if (this.reconnectAttempts >= this.autoReconnectMaxAttempts) {
      console.warn(`Pigeon: reached max reconnect attempts (${this.autoReconnectMaxAttempts}); giving up`);
      return;
    }
    const delay = Math.min(RECONNECT_INITIAL_DELAY * RECONNECT_BACKOFF_FACTOR ** this.reconnectAttempts, RECONNECT_MAX_DELAY);
    this.reconnectAttempts++;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = void 0;
      if (this.destroyed) return;
      try {
        this.openSocket();
      } catch (e) {
        console.error("Pigeon: failed to construct WebSocket during reconnect", e);
        this.scheduleReconnect();
      }
    }, delay);
  }
  pong(to) {
    this.send({
      to,
      type: "pong",
      body: ""
    });
  }
  ping(to) {
    this.send({
      to,
      type: "ping",
      body: ""
    });
  }
  send(message) {
    if (this.socket.readyState !== WebSocket.OPEN) {
      throw new Error(`Pigeon: cannot send while socket is not OPEN (readyState=${this.socket.readyState}). Wait for the socket to open or check \`pigeon.isConnected\` before calling \`send\`.`);
    }
    this.socket.send(JSON.stringify(message));
    this.dispatchSend(message);
  }
  /**
   * Deliberately closes the underlying WebSocket and stops auto-reconnect,
   * without tearing down listeners. Use this for an app-initiated disconnect
   * (e.g. the user logged out) where you still want the registered listeners
   * to observe the `disconnect` event. Unlike `destroy()`, the instance and
   * its listeners stay intact.
   *
   * A pending reconnect attempt, if any, is cancelled. No reconnect is
   * scheduled for the resulting close even when `autoReconnect` is enabled.
   */
  close() {
    if (this.destroyed) return;
    this.intentionalClose = true;
    if (this.reconnectTimer !== void 0) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = void 0;
    }
    this.socket.close();
  }
  /**
   * Re-opens the connection after a `close()` (or any non-destroyed close),
   * reusing the same options and the already-registered listeners. Use this to
   * reconnect to the same room without recreating the instance.
   *
   * No-op if the instance is destroyed, or if a socket is already `OPEN` or
   * `CONNECTING` (so calling it on a live connection cannot orphan the current
   * socket). The reconnect backoff counter is reset. Identity continuity is
   * governed by `staticId`: without it the server assigns a fresh id on rejoin.
   */
  reopen() {
    if (this.destroyed) return;
    const rs = this.socket?.readyState;
    if (rs === WebSocket.OPEN || rs === WebSocket.CONNECTING) return;
    this.reconnectAttempts = 0;
    this.openSocket();
  }
  /**
   * Closes the socket and unregisters every listener this instance has
   * registered. Call this when the Pigeon will not be used again (e.g. on
   * route change or component unmount) to release resources promptly.
   */
  destroy() {
    this.destroyed = true;
    if (this.reconnectTimer !== void 0) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = void 0;
    }
    this.socketAbort?.abort();
    this.socket.close();
    this.receiveListeners.removeAll();
    this.sendListeners.removeAll();
    this.removeAllLifecycleListeners(this.connectMap, "pigeon:connect");
    this.removeAllLifecycleListeners(this.disconnectMap, "pigeon:disconnect");
    this.removeAllLifecycleListeners(this.receiveBinaryMap, "pigeon:receive-binary");
    this.isConnected = false;
  }
  addReceiveMessageListener(target, handler, options) {
    if (target === "*") {
      this.receiveListeners.addString("*", handler, options);
    } else if (target.type instanceof RegExp) {
      this.warnIfOptionsWithRegExp("addReceiveMessageListener", options);
      this.receiveListeners.addRegExp(target.type, handler);
    } else {
      this.warnIfWildcardTypeObject("addReceiveMessageListener", target.type);
      this.receiveListeners.addString(target.type, handler, options);
    }
  }
  removeReceiveMessageListener(target, handler, options) {
    if (target === "*") {
      this.receiveListeners.removeString("*", handler, options);
    } else if (target.type instanceof RegExp) {
      this.warnIfOptionsWithRegExp("removeReceiveMessageListener", options);
      this.receiveListeners.removeRegExp(handler);
    } else {
      this.warnIfWildcardTypeObject("removeReceiveMessageListener", target.type);
      this.receiveListeners.removeString(target.type, handler, options);
    }
  }
  addSendMessageListener(target, handler, options) {
    if (target === "*") {
      this.sendListeners.addString("*", handler, options);
    } else if (target.type instanceof RegExp) {
      this.warnIfOptionsWithRegExp("addSendMessageListener", options);
      this.sendListeners.addRegExp(target.type, handler);
    } else {
      this.warnIfWildcardTypeObject("addSendMessageListener", target.type);
      this.sendListeners.addString(target.type, handler, options);
    }
  }
  removeSendMessageListener(target, handler, options) {
    if (target === "*") {
      this.sendListeners.removeString("*", handler, options);
    } else if (target.type instanceof RegExp) {
      this.warnIfOptionsWithRegExp("removeSendMessageListener", options);
      this.sendListeners.removeRegExp(handler);
    } else {
      this.warnIfWildcardTypeObject("removeSendMessageListener", target.type);
      this.sendListeners.removeString(target.type, handler, options);
    }
  }
  // ============================================================
  // Connection lifecycle listeners
  // ============================================================
  /**
   * Subscribes to the `connect` event, fired once the `init` handshake from
   * the host completes (i.e. when `pigeon.id` and `pigeon.isConnected` become
   * available). Re-subscribing the same handler is a no-op.
   */
  addConnectListener(handler, options) {
    this.addLifecycleListener(this.connectMap, "pigeon:connect", handler, options);
  }
  removeConnectListener(handler, options) {
    this.removeLifecycleListener(this.connectMap, "pigeon:connect", handler, options);
  }
  /**
   * Subscribes to the `disconnect` event, fired when the underlying WebSocket
   * closes (cleanly or otherwise — including the case where the initial
   * connection attempt failed). The handler receives the close reason
   * extracted from the WebSocket `CloseEvent`.
   */
  addDisconnectListener(handler, options) {
    this.addLifecycleListener(this.disconnectMap, "pigeon:disconnect", handler, options);
  }
  removeDisconnectListener(handler, options) {
    this.removeLifecycleListener(this.disconnectMap, "pigeon:disconnect", handler, options);
  }
  /**
   * Subscribes to binary frames. Pigeon Room delivers them on the same socket
   * as text messages; they carry no JSON, so they are handed over as the
   * `ArrayBuffer` they arrived as, for the application to decode.
   *
   * A room with no binary traffic never fires this, and an application that
   * does not subscribe pays nothing: an unheard frame is dropped where it
   * arrives.
   */
  addReceiveBinaryListener(handler, options) {
    this.addLifecycleListener(this.receiveBinaryMap, "pigeon:receive-binary", handler, options);
  }
  removeReceiveBinaryListener(handler, options) {
    this.removeLifecycleListener(this.receiveBinaryMap, "pigeon:receive-binary", handler, options);
  }
  addLifecycleListener(map, eventName, handler, options) {
    if (map.has(handler)) return;
    const wrapped = (event) => {
      const payload = event.detail;
      queueMicrotask(() => {
        try {
          handler(payload);
        } catch (e) {
          console.error(`Error in ${eventName} handler:`, e);
        }
      });
    };
    map.set(handler, wrapped);
    this.events.addEventListener(eventName, wrapped, options);
  }
  removeLifecycleListener(map, eventName, handler, options) {
    const wrapped = map.get(handler);
    if (!wrapped) return;
    this.events.removeEventListener(eventName, wrapped, options);
    map.delete(handler);
  }
  removeAllLifecycleListeners(map, eventName) {
    for (const wrapped of map.values()) {
      this.events.removeEventListener(eventName, wrapped);
    }
    map.clear();
  }
  // ============================================================
  // Deprecated aliases
  // ============================================================
  /**
   * @deprecated since v0.3.0. Use `addReceiveMessageListener` instead.
   *
   * Reason: This alias has no `removeReceiveMessage` counterpart, so listeners
   * registered through it could not be cleaned up reliably. Use the
   * `addReceiveMessageListener` / `removeReceiveMessageListener` pair instead.
   *
   * Replacement: `addReceiveMessageListener(target, handler, options)`.
   *
   * Will be removed in v1.0.0.
   */
  onReceiveMessage(target, handler, options) {
    if (target === "*") {
      this.addReceiveMessageListener("*", handler, options);
    } else if (target.type instanceof RegExp) {
      this.addReceiveMessageListener({
        type: target.type
      }, handler);
    } else {
      this.addReceiveMessageListener({
        type: target.type
      }, handler, options);
    }
  }
  /**
   * @deprecated since v0.3.0. Use `addSendMessageListener` instead.
   *
   * Reason: This alias has no `removeSendMessage` counterpart, so listeners
   * registered through it could not be cleaned up reliably. Use the
   * `addSendMessageListener` / `removeSendMessageListener` pair instead.
   *
   * Replacement: `addSendMessageListener(target, handler, options)`.
   *
   * Will be removed in v1.0.0.
   */
  onSendMessage(target, handler, options) {
    if (target === "*") {
      this.addSendMessageListener("*", handler, options);
    } else if (target.type instanceof RegExp) {
      this.addSendMessageListener({
        type: target.type
      }, handler);
    } else {
      this.addSendMessageListener({
        type: target.type
      }, handler, options);
    }
  }
  // ============================================================
  // Internal: dispatch
  // ============================================================
  dispatchReceive(message) {
    for (const subset of generateSubsets(RECEIVE_FILTERABLE_KEYS)) {
      const filter = {};
      for (const k of subset) {
        filter[k] = message[k];
      }
      const eventName = `pigeon:receive:${normalizeFilter(filter)}`;
      this.events.dispatchEvent(new CustomEvent(eventName, {
        detail: message
      }));
    }
    globalThis.dispatchEvent(new CustomEvent("pigeon:receive", {
      detail: message
    }));
  }
  dispatchReceiveBinary(data) {
    this.events.dispatchEvent(new CustomEvent("pigeon:receive-binary", {
      detail: data
    }));
    globalThis.dispatchEvent(new CustomEvent("pigeon:receive-binary", {
      detail: data
    }));
  }
  dispatchSend(message) {
    for (const subset of generateSubsets(SEND_FILTERABLE_KEYS)) {
      const filter = {};
      for (const k of subset) {
        filter[k] = message[k];
      }
      const eventName = `pigeon:send:${normalizeFilter(filter)}`;
      this.events.dispatchEvent(new CustomEvent(eventName, {
        detail: message
      }));
    }
    globalThis.dispatchEvent(new CustomEvent("pigeon:send", {
      detail: message
    }));
  }
  warnIfOptionsWithRegExp(method, options) {
    if (options !== void 0) {
      console.warn(`${method}: \`options\` are ignored when \`type\` is a RegExp. Use a string \`type\` for native EventAPI options like \`once\` or \`signal\`.`);
    }
  }
  warnIfWildcardTypeObject(method, type) {
    if (type === "*") {
      console.warn(`${method}: \`{ type: "*" }\` is deprecated since v0.3.0 and will be removed in v1.0.0. Pass \`"*"\` directly as the first argument instead.`);
    }
  }
};
export {
  Pigeon,
  isMessageBody
};
