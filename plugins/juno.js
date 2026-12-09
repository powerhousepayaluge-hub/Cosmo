
'use strict';

const API = 'https://api.tempm.email/v1';
const crypto = require('crypto');

const sessions = new Map();

// Generate password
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
    headers
  });

  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    throw new Error(
      data.message ||
      data.error?.message ||
      data.detail ||
      `API Error: HTTP ${response.status}`
    );
  }

  return data;
}

// Get available domains
async function getDomains() {
  const data = await apiRequest('/domains');

  const domains = Array.isArray(data)
    ? data
    : data.domains || data.items || data['hydra:member'] || [];

  return domains
    .map(item => typeof item === 'string' ? item : item.domain)
    .filter(Boolean);
}

// Create JUNO mailbox
async function createJunoMail() {
  const domains = await getDomains();

  if (!domains.length) {
    throw new Error('No available domains from API');
  }

  const password = generatePassword();

  let result = null;
  let address = null;
  let lastError;

  // Try available domains
  for (let attempt = 0; attempt < 5; attempt++) {
    const domain = domains[
      crypto.randomInt(0, domains.length)
    ];

    // Every email starts with juno
    const username =
      'juno' + crypto.randomBytes(4).toString('hex');

    address = `${username}@${domain}`;

    try {
      result = await apiRequest('/accounts', {
        method: 'POST',
        body: JSON.stringify({
          address,
          password
        })
      });

      break;
    } catch (error) {
      lastError = error;

      // Retry only address conflicts
      if (
        !/already|exists|taken|conflict/i.test(error.message)
      ) {
        throw error;
      }
    }
  }

  if (!result) {
    throw lastError || new Error('Account creation failed');
  }

  // API provides initial token according to documentation.
  // Fallback to login if needed.
  let token =
    result.token ||
    result.accessToken ||
    result.access_token;

  if (!token) {
    const login = await apiRequest('/token', {
      method: 'POST',
      body: JSON.stringify({
        address,
        password
      })
    });

    token =
      login.token ||
      login.accessToken ||
      login.access_token;
  }

  if (!token) {
    throw new Error('Mailbox token was not returned');
  }

  return {
    address,
    password,
    token,
    expiresAt: result.expiresAt || null
  };
}

// Get inbox messages
async function getInbox(token) {
  const data = await apiRequest('/messages', {}, token);

  return Array.isArray(data)
    ? data
    : data.messages || data.items || data['hydra:member'] || [];
}

// Get complete message
async function getFullMessage(id, token) {
  return await apiRequest(
    '/messages/' + encodeURIComponent(id),
    {},
    token
  );
}

// Extract text from email
function getMailText(mail) {
  const html = Array.isArray(mail.html)
    ? mail.html.join('\n')
    : mail.html || '';

  return [
    mail.text || '',
    mail.intro || '',
    html,
    mail.body || ''
  ].join('\n');
}

// Send WhatsApp message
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

// Get chat ID
function getChatId(message) {
  return (
    message.jid ||
    message.chat ||
    message.key?.remoteJid
  );
}

// Find mailbox
function findSession(chatId, email = null) {
  if (email) {
    const session = sessions.get(email.toLowerCase());

    return session?.chatId === chatId
      ? session
      : null;
  }

  return [...sessions.values()]
    .reverse()
    .find(session => session.chatId === chatId) || null;
}

// JUNO CREATE COMMAND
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
      await sendText(
        message,
        '⏳ Creating JUNO mailbox...'
      );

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
        `⏳ Mailbox lifetime: 1 hour\n\n` +
        `⚡ Powered by JUNO GAMER\n` +
        `╰━━━━━━━━━━━━━━━━━━━━╯`
      );

    } catch (error) {
      await sendText(
        message,
        `❌ JUNO Error:\n${error.message}`
      );
    }
  }
);

// JUNO INBOX COMMAND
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
          `📭 No messages received yet.\n\n${session.address}`
        );
      }

      const latest = messages[0];

      const full = latest.id
        ? await getFullMessage(latest.id, session.token)
        : latest;

      const sender =
        full.from?.address ||
        full.from ||
        'Unknown';

      const subject =
        full.subject || 'No Subject';

      const body = getMailText(full)
        .slice(0, 2500) || '(Empty message)';

      await sendText(
        message,
        `╭━━━〔 JUNO INBOX 〕━━━╮\n\n` +
        `📧 Email: ${session.address}\n` +
        `👤 From: ${sender}\n` +
        `📌 Subject: ${subject}\n` +
        `📨 Total: ${messages.length}\n\n` +
        `📝 Message:\n${body}\n\n` +
        `⚡ JUNO GAMER\n` +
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

// JUNO OTP COMMAND
Cosmo(
  {
    pattern: 'junootp',
    fromMe: false,
    desc: 'Extract OTP from JUNO emails',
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
          '📭 No emails received yet.'
        );
      }

      let found = null;
      let subject = '';

      for (const item of messages) {
        const mail = item.id
          ? await getFullMessage(item.id, session.token)
          : item;

        const body = getMailText(mail);

        // Find 4 to 8 digit codes
        const matches = body.match(/\b\d{4,8}\b/g);

        if (matches?.length) {
          found = [...new Set(matches)].join(', ');
          subject = mail.subject || 'No Subject';
          break;
        }
      }

      if (!found) {
        return sendText(
          message,
          `❌ OTP not found.\nEmail: ${session.address}`
        );
      }

      await sendText(
        message,
        `╭━━━〔 JUNO OTP 〕━━━╮\n\n` +
        `📧 Email: ${session.address}\n` +
        `📌 Subject: ${subject}\n` +
        `🔐 OTP: ${found}\n\n` +
        `⚡ Powered by JUNO GAMER\n` +
        `╰━━━━━━━━━━━━━━━━━━╯`
      );

    } catch (error) {
      await sendText(
        message,
        `❌ OTP Error:\n${error.message}`
      );
    }
  }
);
