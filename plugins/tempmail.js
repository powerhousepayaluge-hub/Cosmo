
'use strict';

const API = 'https://api.tempm.email/v1';
const crypto = require('crypto');
const sessions = new Map();

// Generate mailbox password
function generatePassword() {
  return 'Juno@' + crypto.randomBytes(8).toString('hex');
}

// API request
async function apiRequest(path, options = {}, token = null) {
  const headers = {
    Accept: 'application/json',
    ...(options.body ? { 'Content-Type': 'application/json' } : {}),
    ...(token ? { Authorization: `Bearer ${token}` } : {})
  };

  const response = await fetch(API + path, {
    ...options,
    headers,
    signal: AbortSignal.timeout(15000)
  });

  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    throw new Error(
      data.detail ||
      data.message ||
      data.error?.message ||
      `HTTP ${response.status}`
    );
  }

  return data;
}

// Get available domains
async function getDomains() {
  const data = await apiRequest('/domains');

  const items = Array.isArray(data)
    ? data
    : data.items || data.domains || [];

  return items
    .filter(item => typeof item === 'string' || item.active !== false)
    .map(item => typeof item === 'string' ? item : item.domain)
    .filter(Boolean);
}

// Create JUNO mailbox
async function createJunoMail() {
  const domains = await getDomains();

  if (!domains.length) {
    throw new Error('No available email domains');
  }

  const password = generatePassword();
  let result;
  let address;
  let lastError;

  for (let attempt = 0; attempt < 5; attempt++) {
    const domain = domains[crypto.randomInt(0, domains.length)];
    const username = 'juno' + crypto.randomBytes(5).toString('hex');
    address = `${username}@${domain}`;

    try {
      result = await apiRequest('/accounts', {
        method: 'POST',
        body: JSON.stringify({ address, password })
      });
      break;
    } catch (error) {
      lastError = error;

      if (!/already|exists|taken|conflict/i.test(error.message)) {
        throw error;
      }
    }
  }

  if (!result) {
    throw lastError || new Error('Account creation failed');
  }

  const token = result.token;

  if (!token) {
    throw new Error('API did not return mailbox token');
  }

  return { address, password, token };
}

// FIXED: Get message list
async function getInbox(token) {
  const data = await apiRequest('/messages?limit=100', {}, token);

  return Array.isArray(data)
    ? data
    : data.items || data.messages || [];
}

// FIXED: Fetch individual full message
async function getFullMessage(id, token) {
  return await apiRequest(
    '/messages/' + encodeURIComponent(id),
    {},
    token
  );
}

// Convert HTML into readable text
function htmlToText(html) {
  return String(html || '')
    .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<script[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h[1-6])>/gi, '\n')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n')
    .trim();
}

// FIXED: Actual tempm.email message fields
function getMailText(mail) {
  const text = mail.text_body || '';
  const html = mail.sanitized_html_body || '';

  if (typeof text === 'string' && text.trim()) {
    return text.trim();
  }

  return htmlToText(html);
}

// Get sender
function getSender(mail) {
  const from = mail.from || mail.sender || '';

  if (typeof from === 'string') return from;

  if (from && typeof from === 'object') {
    return from.address || from.email || from.name || 'Unknown';
  }

  return 'Unknown';
}

// WhatsApp reply
async function sendText(message, text) {
  if (typeof message.reply === 'function') {
    return message.reply(text);
  }

  const jid =
    message.jid ||
    message.chat ||
    message.key?.remoteJid;

  if (message.sock?.sendMessage && jid) {
    return message.sock.sendMessage(
      jid,
      { text },
      { quoted: message.msg || message }
    );
  }

  throw new Error('WhatsApp reply unavailable');
}

// Chat ID
function getChatId(message) {
  return (
    message.jid ||
    message.chat ||
    message.key?.remoteJid
  );
}

// Find session
function findSession(chatId, email = null) {
  if (email) {
    const session = sessions.get(email.toLowerCase());
    return session?.chatId === chatId ? session : null;
  }

  return [...sessions.values()]
    .reverse()
    .find(session => session.chatId === chatId) || null;
}

// JUNO CREATE
Cosmo(
  {
    pattern: 'juno',
    fromMe: false,
    desc: 'Create JUNO temporary email',
    type: 'tools'
  },
  async (message) => {
    const chatId = getChatId(message);

    try {
      await sendText(message, '⏳ Creating Your Temporary Email...');

      const mail = await createJunoMail();

      sessions.set(mail.address.toLowerCase(), {
        ...mail,
        chatId
      });

      await sendText(
        message,
        `╭━━━〔 JUNO TEMP MAIL 〕━━━╮\n\n` +
        `📧 Email:\n${mail.address}\n\n` +
        `🔑 Password:\n${mail.password}\n\n` +
        `📥 Inbox: .junoinbox\n` +
        `🔐 OTP: .junootp\n\n` +
        `⏳ Lifetime: 1 hour\n\n` +
        `⚡ Powered by JUNO GAMER\n` +
        `╰━━━━━━━━━━━━━━━━━━━━╯`
      );

    } catch (error) {
      await sendText(message, `❌ JUNO Error:\n${error.message}`);
    }
  }
);

// JUNO INBOX
Cosmo(
  {
    pattern: 'junoinbox',
    fromMe: false,
    desc: 'Check JUNO inbox',
    type: 'tools'
  },
  async (message) => {
    const chatId = getChatId(message);

    const raw = String(
      message.body || message.text || ''
    ).trim();

    const email = raw.split(/\s+/)[1];

    try {
      const session = findSession(
        chatId,
        email?.includes('@') ? email : null
      );

      if (!session) {
        return sendText(
          message,
          '❌ No JUNO mailbox found.\nUse .juno first.'
        );
      }

      const messages = await getInbox(session.token);

      if (!messages.length) {
        return sendText(
          message,
          `📭 No messages received.\n${session.address}`
        );
      }

      const output = [];

      for (const item of messages.slice(0, 5)) {
        if (!item.id) continue;

        const full = await getFullMessage(
          item.id,
          session.token
        );

        const sender = getSender(full);

        const subject =
          full.subject || item.subject || 'No Subject';

        const body = getMailText(full);

        output.push(
          `👤 From: ${sender}\n` +
          `📌 Subject: ${subject}\n\n` +
          `📝 Message:\n${body || 'Message body is empty in API response.'}`
        );
      }

      if (!output.length) {
        return sendText(
          message,
          '❌ Message ID not found in API response.'
        );
      }

      await sendText(
        message,
        `╭━━━〔 JUNO INBOX 〕━━━╮\n\n` +
        `📧 Email: ${session.address}\n` +
        `📨 Total: ${messages.length}\n\n` +
        output.join('\n\n━━━━━━━━━━━━━━\n\n') +
        `\n\n⚡ JUNO GAMER\n` +
        `╰━━━━━━━━━━━━━━━━━━╯`
      );

    } catch (error) {
      await sendText(
        message,
        `❌ Inbox Error:\n${error.message}`
      );
    }
  }
);

// JUNO OTP
Cosmo(
  {
    pattern: 'junootp',
    fromMe: false,
    desc: 'Extract JUNO OTP',
    type: 'tools'
  },
  async (message) => {
    const chatId = getChatId(message);

    const raw = String(
      message.body || message.text || ''
    ).trim();

    const email = raw.split(/\s+/)[1];

    try {
      const session = findSession(
        chatId,
        email?.includes('@') ? email : null
      );

      if (!session) {
        return sendText(
          message,
          '❌ No JUNO mailbox found.\nUse .juno first.'
        );
      }

      const messages = await getInbox(session.token);

      if (!messages.length) {
        return sendText(message, '📭 No emails received yet.');
      }

      for (const item of messages) {
        if (!item.id) continue;

        const mail = await getFullMessage(
          item.id,
          session.token
        );

        const body = getMailText(mail);

        const matches = body.match(/\b\d{4,8}\b/g);

        if (matches?.length) {
          return sendText(
            message,
            `╭━━━〔 JUNO OTP 〕━━━╮\n\n` +
            `📧 Email: ${session.address}\n` +
            `📌 Subject: ${mail.subject || 'No Subject'}\n` +
            `🔐 OTP: ${[...new Set(matches)].join(', ')}\n\n` +
            `⚡ Powered by JUNO GAMER\n` +
            `╰━━━━━━━━━━━━━━━━━━╯`
          );
        }
      }

      await sendText(
        message,
        `❌ OTP not found.\nEmail: ${session.address}\n` +
        `Check .junoinbox for verification links.`
      );

    } catch (error) {
      await sendText(
        message,
        `❌ OTP Error:\n${error.message}`
      );
    }
  }
);
