// The browser half of SuperLine.Unity on Unity Web: the WebSocket transport (BrowserWebSocket.cs) and the Cloudflare
// fast path (CloudflareFastPath.Web.cs). Every callback into C# runs on the one thread Unity Web has.
var SuperLineWeb = {
  $SL: {
    next: 1,
    ws: {},
    ws_cb: null,
    fp: {},
    fp_cb: null,

    text: function (cb, id, s) {
      var p = stringToNewUTF8(s);
      try {
        cb(id, p);
      } finally {
        _free(p);
      }
    },

    // The `a=max-message-size` an SDP advertises; RFC 8841 makes 64 KiB the default and 0 "no limit".
    maxMessageSize: function (sdp) {
      var m = /^a=max-message-size:(\d+)\s*$/m.exec(sdp);
      if (!m) return 65536;
      var n = Number(m[1]);
      return n === 0 ? Infinity : n;
    },

    // Close channels, then the peer connection once each has reported its close (or after 2 s).
    shut: function (channels, pc) {
      var open = channels.filter(function (dc) {
        return dc && dc.readyState !== 'closed';
      });
      var left = open.length;
      var done = false;
      var finish = function () {
        if (done) return;
        done = true;
        try {
          pc.close();
        } catch (e) {}
      };
      if (!left) return finish();
      open.forEach(function (dc) {
        dc.addEventListener('close', function () {
          if (--left === 0) finish();
        }, { once: true });
        dc.close();
      });
      setTimeout(finish, 2000);
    },
  },

  SuperLineWsInit__deps: ['$SL'],
  SuperLineWsInit: function (open, message, close) {
    SL.ws_cb = {
      open: function (id) {
        {{{ makeDynCall('vi', 'open') }}}(id);
      },
      message: function (id, p) {
        {{{ makeDynCall('vip', 'message') }}}(id, p);
      },
      close: function (id, code, reason) {
        var p = stringToNewUTF8(reason);
        try {
          {{{ makeDynCall('viip', 'close') }}}(id, code, p);
        } finally {
          _free(p);
        }
      },
    };
  },

  SuperLineWsOpen__deps: ['$SL'],
  SuperLineWsOpen: function (url) {
    var id = SL.next++;
    var cb = SL.ws_cb;
    var closed = function (code, reason) {
      if (!SL.ws[id]) return;
      delete SL.ws[id];
      cb.close(id, code, reason || '');
    };
    var ws;
    try {
      ws = new WebSocket(UTF8ToString(url));
    } catch (e) {
      SL.ws[id] = {};
      setTimeout(function () {
        closed(1006);
      }, 0);
      return id;
    }
    SL.ws[id] = ws;
    ws.onopen = function () {
      if (SL.ws[id] === ws) cb.open(id);
    };
    ws.onmessage = function (e) {
      if (SL.ws[id] === ws && typeof e.data === 'string') SL.text(cb.message, id, e.data);
    };
    ws.onclose = function (e) {
      closed(e.code || 1005, e.reason);
    };
    return id;
  },

  SuperLineWsSend__deps: ['$SL'],
  SuperLineWsSend: function (id, text) {
    var ws = SL.ws[id];
    if (ws && ws.readyState === 1) ws.send(UTF8ToString(text));
  },

  SuperLineWsClose__deps: ['$SL'],
  SuperLineWsClose: function (id, code, reason) {
    var ws = SL.ws[id];
    if (!ws || !ws.close) return;
    try {
      ws.close(code, UTF8ToString(reason));
    } catch (e) {
      ws.close();
    }
  },

  SuperLineFastInit__deps: ['$SL'],
  SuperLineFastInit: function (signal, up, message, down) {
    SL.fp_cb = {
      signal: function (id, p) {
        {{{ makeDynCall('vip', 'signal') }}}(id, p);
      },
      up: function (id, maxBytes) {
        {{{ makeDynCall('vii', 'up') }}}(id, maxBytes);
      },
      message: function (id, p, n) {
        {{{ makeDynCall('vipi', 'message') }}}(id, p, n);
      },
      down: function (id) {
        {{{ makeDynCall('vi', 'down') }}}(id);
      },
    };
  },

  // One peer connection to the SFU, set up from its offer through C#'s signal; frames arrive on one lossy channel,
  // input leaves on another. The same steps as @super-line/multiplayer-cloudflare's browser client.
  SuperLineFastOpen__deps: ['$SL'],
  SuperLineFastOpen: function (id, iceServersJson) {
    var cb = SL.fp_cb;
    var MAX_BYTES = 262144;
    var ice = UTF8ToString(iceServersJson);
    var link = { ended: false, up: false, reply: null };
    SL.fp[id] = link;

    var release = function () {
      link.ended = true;
      delete SL.fp[id];
      if (link.reply) link.reply(null);
      SL.shut([link.frame, link.input], link.pc);
    };
    var down = function () {
      if (link.ended) return;
      release();
      cb.down(id);
    };
    link.release = release;
    link.down = down;
    var ask = function (s, t) {
      return new Promise(function (resolve, reject) {
        link.reply = function (v) {
          link.reply = null;
          if (link.ended || !v || v.t !== t) return reject(new Error("Expected a '" + t + "' signal"));
          resolve(v);
        };
        SL.text(cb.signal, id, JSON.stringify(s));
      });
    };
    var connected = function (pc) {
      return new Promise(function (resolve, reject) {
        var check = function () {
          var s = pc.connectionState;
          if (s === 'connected') resolve();
          else if (s === 'failed' || s === 'closed') reject(new Error('The peer connection ' + s));
          else return;
          pc.removeEventListener('connectionstatechange', check);
        };
        pc.addEventListener('connectionstatechange', check);
        check();
      });
    };
    var opened = function (dc) {
      return new Promise(function (resolve, reject) {
        if (dc.readyState === 'open') return resolve();
        dc.addEventListener('open', function () {
          resolve();
        }, { once: true });
        dc.addEventListener('close', function () {
          reject(new Error('Channel ' + dc.label + ' closed before it opened'));
        }, { once: true });
      });
    };
    var wait = function (ms) {
      return new Promise(function (resolve) {
        setTimeout(resolve, ms);
      });
    };

    (async function () {
      var pc = (link.pc = new RTCPeerConnection({ iceServers: ice ? JSON.parse(ice) : [{ urls: 'stun:stun.cloudflare.com:3478' }] }));
      pc.addEventListener('connectionstatechange', function () {
        if (pc.connectionState === 'failed' || pc.connectionState === 'closed') down();
      });
      var offer = await ask({ t: 'open' }, 'offer');
      if (typeof offer.sdp !== 'string') throw new Error('The offer has no SDP');
      await pc.setRemoteDescription({ type: 'offer', sdp: offer.sdp });
      await pc.setLocalDescription(await pc.createAnswer());
      var sdp = pc.localDescription && pc.localDescription.sdp;
      if (!sdp) throw new Error('The peer produced no answer');
      await ask({ t: 'answer', sdp: sdp }, 'answered');
      await connected(pc);
      if (link.ended) return;
      var ch = await ask({ t: 'connected' }, 'channels');
      if (![ch.frame, ch.input].every(function (n) { return typeof n === 'number' && n >= 0; }))
        throw new Error('The channels reply is malformed');
      var frame = (link.frame = pc.createDataChannel('frames', { negotiated: true, id: ch.frame, ordered: false, maxRetransmits: 0 }));
      var input = (link.input = pc.createDataChannel('input', { negotiated: true, id: ch.input, ordered: false, maxRetransmits: 0 }));
      frame.binaryType = 'arraybuffer';
      frame.addEventListener('message', function (e) {
        if (link.ended || !(e.data instanceof ArrayBuffer)) return;
        var b = new Uint8Array(e.data);
        var p = _malloc(b.length);
        HEAPU8.set(b, p);
        try {
          cb.message(id, p, b.length);
        } finally {
          _free(p);
        }
      });
      frame.addEventListener('close', down);
      input.addEventListener('close', down);
      await Promise.all([opened(frame), opened(input)]);
      // A waitForAck subscription forwards nothing until its subscriber sends; the channel is lossy, so three times.
      for (var i = 0; i < 3; i++) {
        if (i) await wait(30);
        if (link.ended || frame.readyState !== 'open') return;
        frame.send('ack');
      }
      var theirs = typeof ch.maxBytes === 'number' && ch.maxBytes > 0 ? ch.maxBytes : Infinity;
      var sctp = pc.sctp && pc.sctp.maxMessageSize > 0 ? pc.sctp.maxMessageSize : MAX_BYTES;
      var max = Math.min(MAX_BYTES, theirs, SL.maxMessageSize(sdp), sctp);
      link.up = true;
      cb.up(id, max);
    })().catch(down);
  },

  SuperLineFastReply__deps: ['$SL'],
  SuperLineFastReply: function (id, json) {
    var link = SL.fp[id];
    if (!link || !link.reply) return;
    var v = null;
    if (json) {
      try {
        v = JSON.parse(UTF8ToString(json));
      } catch (e) {}
    }
    link.reply(v);
  },

  SuperLineFastSend__deps: ['$SL'],
  SuperLineFastSend: function (id, data, length) {
    var link = SL.fp[id];
    if (!link || !link.up || link.ended || !link.input) return;
    try {
      link.input.send(HEAPU8.slice(data, data + length));
    } catch (e) {
      link.down();
    }
  },

  SuperLineFastClose__deps: ['$SL'],
  SuperLineFastClose: function (id) {
    var link = SL.fp[id];
    if (link && !link.ended) link.release();
  },
};

autoAddDeps(SuperLineWeb, '$SL');
mergeInto(LibraryManager.library, SuperLineWeb);
