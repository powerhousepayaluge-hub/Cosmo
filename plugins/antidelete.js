
'use strict';

const {
  downloadMediaMessage,
  jidNormalizedUser,
  WAMessageStubType
} = require('@whiskeysockets/baileys');

const STATES = new WeakMap();
const ATTACHED = new WeakSet();

const MAX_CACHE = 3000;
const CACHE_TIME = 24 * 60 * 60 * 1000;

function getContent(message) {
  let content = message?.message;

  for (let i = 0; i < 10 && content; i++) {
    const wrappers = [
      'ephemeralMessage',
      'viewOnceMessage',
      'viewOnceMessageV2',
      'viewOnceMessageV2Extension',
      'documentWithCaptionMessage'
    ];

    const wrapper = wrappers.find(
      key => content[key]?.message
    );

    if (!wrapper) break;
    content = content[wrapper].message;
  }

  return content;
}

function getText(message) {
  const content = getContent(message);
  if (!content) return '';

  return (
    content.conversation ||
    content.extendedTextMessage?.text ||
    content.imageMessage?.caption ||
    content.videoMessage?.caption ||
    content.documentMessage?.caption ||
    content.buttonsResponseMessage?.selectedDisplayText ||
    content.listResponseMessage?.title ||
    ''
  );
}

function getSender(message) {
  const key = message.key || {};

  return (
    message.pushName ||
    key.participant ||
    key.remoteJid ||
    'Unknown'
  );
}

function getCacheKey(key) {
  return `${key.remoteJid}:${key.id}`;
}

async function sendReply(message, text) {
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

function getCommand(message) {
  const content = getContent(message.msg || message);

  const text = String(
    message.text ||
    message.body ||
    content?.conversation ||
    content?.extendedTextMessage?.text ||
    ''
  ).trim();

  return text.toLowerCase().split(/\s+/);
}

function setupAntiDelete(sock, state) {
  if (ATTACHED.has(sock)) return;

  if (!sock.ev || !sock.sendMessage) {
    throw new Error('Baileys socket unavailable');
  }

  ATTACHED.add(sock);

  // Save incoming messages before deletion
  sock.ev.on('messages.upsert', ({ messages, type, requestId }) => {
    if (!state.enabled || type !== 'notify' || requestId) return;

    for (const msg of messages || []) {
      if (!msg.message || msg.key?.fromMe) continue;

      const jid = msg.key?.remoteJid || '';

      if (
        !msg.key?.id ||
        jid === 'status@broadcast' ||
        jid.endsWith('@newsletter')
      ) continue;

      const content = getContent(msg);
      if (!content || content.protocolMessage) continue;

      const key = getCacheKey(msg.key);

      state.cache.set(key, {
        message: msg,
        savedAt: Date.now()
      });

      while (state.cache.size > MAX_CACHE) {
        const oldest = state.cache.keys().next().value;
        state.cache.delete(oldest);
      }
    }
  });

  // Detect deleted messages
  sock.ev.on('messages.update', async updates => {
    if (!state.enabled) return;

    for (const item of updates || []) {
      const update = item.update || {};

      const isRevoke =
        update.messageStubType === WAMessageStubType?.REVOKE ||
        update.messageStubType === 'REVOKE';

      if (!isRevoke) continue;

      const key = item.key;
      if (!key?.remoteJid || !key?.id) continue;

      await restoreDeleted(sock, state, key);
    }
  });

  // Fallback for protocol revoke events
  sock.ev.on('messages.upsert', async ({ messages, type, requestId }) => {
    if (!state.enabled || type !== 'notify' || requestId) return;

    for (const msg of messages || []) {
      const content = getContent(msg);
      const revoke = content?.protocolMessage;

      if (
        !revoke ||
        revoke.type !== 0 ||
        !revoke.key?.id
      ) continue;

      await restoreDeleted(sock, state, {
        ...msg.key,
        id: revoke.key.id
      });
    }
  });

  console.log('[JUNO ANTIDELETE] Listener attached');
}

async function restoreDeleted(sock, state, key) {
  const cacheKey = getCacheKey(key);

  if (state.processed.has(cacheKey)) return;

  const saved = state.cache.get(cacheKey);

  if (!saved) {
    console.log('[JUNO ANTIDELETE] Original message not found');
    return;
  }

  state.processed.add(cacheKey);
  state.cache.delete(cacheKey);

  if (Date.now() - saved.savedAt > CACHE_TIME) return;

  const original = saved.message;
  const sender = getSender(original);
  const content = getContent(original);
  const text = getText(original);

  // Required format: no title and no chat number
  const header =
    `👤 Deleted by: ${sender}\n\n` +
    `📩 Received message:`;

  let target;

  try {
    if (state.mode === 'pm') {
      if (!sock.user?.id) {
        throw new Error('Bot WhatsApp number unavailable');
      }

      target = jidNormalizedUser
        ? jidNormalizedUser(sock.user.id)
        : sock.user.id;
    } else {
      target = key.remoteJid;
    }

    if (!target) {
      throw new Error('Destination unavailable');
    }

    const mediaTypes = [
      'imageMessage',
      'videoMessage',
      'audioMessage',
      'documentMessage',
      'stickerMessage'
    ];

    const mediaType = mediaTypes.find(
      type => content?.[type]
    );

    // Text message: everything in one bubble
    if (!mediaType) {
      await sock.sendMessage(target, {
        text: `${header}\n${text || '[Unsupported message type]'}`
      });

      console.log('[JUNO ANTIDELETE] Message restored:', cacheKey);
      return;
    }

    const media = content[mediaType];

    const buffer = await downloadMediaMessage(
      original,
      'buffer',
      {},
      {
        reuploadRequest: sock.updateMediaMessage
          ? sock.updateMediaMessage.bind(sock)
          : undefined
      }
    );

    if (!buffer || !buffer.length) {
      throw new Error('Media download failed');
    }

    let payload;

    switch (mediaType) {
      case 'imageMessage':
        payload = {
          image: buffer,
          caption: `${header}\n${text || ''}`.trim()
        };
        break;

      case 'videoMessage':
        payload = {
          video: buffer,
          caption: `${header}\n${text || ''}`.trim(),
          gifPlayback: media.gifPlayback || false
        };
        break;

      case 'documentMessage':
        payload = {
          document: buffer,
          mimetype: media.mimetype || 'application/octet-stream',
          fileName: media.fileName || 'recovered-file',
          caption: `${header}\n${text || ''}`.trim()
        };
        break;

      case 'audioMessage':
        await sock.sendMessage(target, {
          text: `${header}\n${text || ''}`.trim()
        });

        payload = {
          audio: buffer,
          mimetype: media.mimetype || 'audio/mpeg',
          ptt: media.ptt || false
        };
        break;

      case 'stickerMessage':
        await sock.sendMessage(target, {
          text: `${header}\n${text || ''}`.trim()
        });

        payload = {
          sticker: buffer
        };
        break;
    }

    if (payload) {
      await sock.sendMessage(target, payload);
    }

    console.log('[JUNO ANTIDELETE] Message restored:', cacheKey);

  } catch (error) {
    console.error('[JUNO ANTIDELETE ERROR]', error);

    if (target) {
      try {
        await sock.sendMessage(target, {
          text:
            '⚠️ JUNO ANTIDELETE: Message detected, but recovery failed.\n' +
            error.message
        });
      } catch (sendError) {
        console.error('[JUNO ANTIDELETE SEND ERROR]', sendError);
      }
    }
  }
}

Cosmo(
  {
    pattern: 'antidelete',
    fromMe: true,
    desc: 'Recover deleted WhatsApp messages',
    type: 'settings'
  },
  async (message) => {
    try {
      const sock = message.sock;

      if (!sock) {
        return sendReply(
          message,
          '❌ WhatsApp connection unavailable'
        );
      }

      let state = STATES.get(sock);

      if (!state) {
        state = {
          enabled: false,
          mode: 'chat',
          cache: new Map(),
          processed: new Set()
        };

        STATES.set(sock, state);
      }

      setupAntiDelete(sock, state);

      const args = getCommand(message);
      const action = args[1] || 'help';

      if (action === 'on') {
        state.enabled = true;

        return sendReply(
          message,
          '✅ JUNO ANTIDELETE ENABLED\n\n' +
          '📩 Deleted messages will be recovered.\n' +
          '📍 Mode: ' + state.mode.toUpperCase()
        );
      }

      if (action === 'off') {
        state.enabled = false;

        return sendReply(
          message,
          '❌ JUNO ANTIDELETE DISABLED'
        );
      }

      if (action === 'chat') {
        state.mode = 'chat';

        return sendReply(
          message,
          '✅ ANTIDELETE MODE: CHAT\n\n' +
          'Deleted messages will appear in the original chat.'
        );
      }

      if (action === 'pm') {
        state.mode = 'pm';

        return sendReply(
          message,
          '✅ ANTIDELETE MODE: PERSONAL\n\n' +
          'Deleted messages will be sent to your own WhatsApp self-chat.'
        );
      }

      if (action === 'status') {
        return sendReply(
          message,
          '📌 JUNO ANTIDELETE STATUS\n\n' +
          'Status: ' + (state.enabled ? 'ON' : 'OFF') + '\n' +
          'Mode: ' + state.mode.toUpperCase() + '\n' +
          'Cached messages: ' + state.cache.size
        );
      }

      return sendReply(
        message,
        '🛡️ JUNO ANTIDELETE\n\n' +
        '.antidelete on\n' +
        '.antidelete off\n' +
        '.antidelete chat\n' +
        '.antidelete pm\n' +
        '.antidelete status'
      );

    } catch (error) {
      console.error('[JUNO ANTIDELETE ERROR]', error);

      return sendReply(
        message,
        '❌ AntiDelete Error: ' + error.message
      );
    }
  }
);
