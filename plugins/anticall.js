
'use strict';

const CALL_STATES = new WeakMap();
const ATTACHED_SOCKETS = new WeakSet();

const AUTO_REPLY = "I'm busy now, I'll call you later";

async function sendText(message, text) {
  if (typeof message.reply === 'function') {
    return message.reply(text);
  }

  const jid =
    message.jid ||
    message.chat ||
    message.key?.remoteJid;

  if (message.sock?.sendMessage && jid) {
    return message.sock.sendMessage(jid, { text });
  }

  throw new Error('WhatsApp reply unavailable');
}

function getCommandText(message) {
  const msg = message.msg?.message || message.message || {};

  return String(
    message.text ||
    message.body ||
    msg.conversation ||
    msg.extendedTextMessage?.text ||
    ''
  ).trim().toLowerCase();
}

function setupAntiCall(sock, state) {
  if (ATTACHED_SOCKETS.has(sock)) return;

  if (!sock.ev || typeof sock.rejectCall !== 'function') {
    throw new Error('Baileys call handler unavailable');
  }

  ATTACHED_SOCKETS.add(sock);

  sock.ev.on('call', async (calls) => {
    if (!state.enabled || !Array.isArray(calls)) return;

    for (const call of calls) {
      if (call.status !== 'offer') continue;

      try {
        // Reject incoming voice and video calls
        await sock.rejectCall(call.id, call.from);

        console.log('[JUNO ANTICALL] Call rejected:', call.from);

        // Send automatic reply to the caller
        try {
          await sock.sendMessage(call.from, {
            text: AUTO_REPLY
          });

          console.log('[JUNO ANTICALL] Auto reply sent');
        } catch (error) {
          console.error('[JUNO ANTICALL] Message error:', error);
        }

      } catch (error) {
        console.error('[JUNO ANTICALL] Reject error:', error);
      }
    }
  });
}

Cosmo(
  {
    pattern: 'anticall',
    fromMe: true,
    desc: 'Automatically reject incoming WhatsApp calls',
    type: 'settings'
  },
  async (message) => {
    try {
      const sock = message.sock;

      if (!sock) {
        return sendText(message, '❌ WhatsApp connection unavailable');
      }

      let state = CALL_STATES.get(sock);

      if (!state) {
        state = { enabled: false };
        CALL_STATES.set(sock, state);
      }

      setupAntiCall(sock, state);

      const command = getCommandText(message);
      const action = command.split(/\s+/).pop();

      if (action === 'on') {
        state.enabled = true;

        return sendText(
          message,
          '✅ JUNO ANTICALL ENABLED\n\n' +
          '📵 All incoming voice and video calls will be rejected.\n' +
          '💬 Auto reply: ' + AUTO_REPLY
        );
      }

      if (action === 'off') {
        state.enabled = false;

        return sendText(
          message,
          '❌ JUNO ANTICALL DISABLED'
        );
      }

      if (action === 'status') {
        return sendText(
          message,
          state.enabled
            ? '✅ ANTICALL STATUS: ON'
            : '❌ ANTICALL STATUS: OFF'
        );
      }

      return sendText(
        message,
        '📵 JUNO ANTICALL\n\n' +
        '• .anticall on\n' +
        '• .anticall off\n' +
        '• .anticall status'
      );

    } catch (error) {
      console.error('[JUNO ANTICALL ERROR]', error);

      return sendText(
        message,
        '❌ AntiCall Error: ' + error.message
      );
    }
  }
);
