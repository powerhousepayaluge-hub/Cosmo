
'use strict';

const {
  downloadContentFromMessage
} = require('@whiskeysockets/baileys');

const ffmpegStatic = require('ffmpeg-static');
const { execFile } = require('child_process');
const { promisify } = require('util');
const fs = require('fs');
const os = require('os');
const path = require('path');

const execFileAsync = promisify(execFile);

function getQuotedMessage(message) {
  const roots = [
    message.quoted,
    message.msg,
    message.message
  ].filter(Boolean);

  const visited = new Set();

  function search(obj, depth = 0) {
    if (
      !obj ||
      typeof obj !== 'object' ||
      depth > 10 ||
      visited.has(obj)
    ) {
      return null;
    }

    visited.add(obj);

    if (obj.quotedMessage) {
      return obj.quotedMessage;
    }

    if (obj.audioMessage || obj.documentMessage) {
      return obj;
    }

    for (const value of Object.values(obj)) {
      if (value && typeof value === 'object') {
        const found = search(value, depth + 1);
        if (found) return found;
      }
    }

    return null;
  }

  for (const root of roots) {
    const found = search(root);
    if (found) return found;
  }

  return null;
}

function getAudioMedia(quoted) {
  if (!quoted) return null;

  if (quoted.audioMessage) {
    return {
      media: quoted.audioMessage,
      type: 'audio'
    };
  }

  if (quoted.documentMessage) {
    const doc = quoted.documentMessage;
    const mime = doc.mimetype || '';

    if (
      mime.startsWith('audio/') ||
      /\.mp3$/i.test(doc.fileName || '')
    ) {
      return {
        media: doc,
        type: 'document'
      };
    }
  }

  return null;
}

async function downloadMedia(media, type, outputPath) {
  const stream = await downloadContentFromMessage(
    media,
    type
  );

  const chunks = [];

  for await (const chunk of stream) {
    chunks.push(chunk);
  }

  fs.writeFileSync(outputPath, Buffer.concat(chunks));
}

async function convertToVoice(inputPath, outputPath) {
  const ffmpeg = ffmpegStatic || 'ffmpeg';

  await execFileAsync(ffmpeg, [
    '-y',
    '-i', inputPath,
    '-vn',
    '-ac', '1',
    '-ar', '48000',
    '-c:a', 'libopus',
    '-b:a', '32k',
    '-application', 'voip',
    '-f', 'ogg',
    outputPath
  ], {
    timeout: 120000,
    maxBuffer: 10 * 1024 * 1024
  });
}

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

Cosmo(
  {
    pattern: 'voicemsg',
    fromMe: false,
    desc: 'Convert replied audio to WhatsApp voice note',
    type: 'tools'
  },
  async (message) => {
    let tempDir;

    try {
      const quoted = getQuotedMessage(message);
      const audio = getAudioMedia(quoted);

      if (!audio) {
        return sendText(
          message,
          '❌ Please reply to an audio or MP3 file with .voicemsg'
        );
      }

      const jid =
        message.jid ||
        message.chat ||
        message.key?.remoteJid;

      if (!jid || !message.sock?.sendMessage) {
        throw new Error('WhatsApp connection unavailable');
      }

      tempDir = fs.mkdtempSync(
        path.join(os.tmpdir(), 'cosmo-voice-')
      );

      const inputPath = path.join(tempDir, 'input.audio');
      const outputPath = path.join(tempDir, 'voice.ogg');

      await downloadMedia(
        audio.media,
        audio.type,
        inputPath
      );

      if (
        !fs.existsSync(inputPath) ||
        fs.statSync(inputPath).size === 0
      ) {
        throw new Error('Downloaded audio is empty');
      }

      await convertToVoice(inputPath, outputPath);

      if (
        !fs.existsSync(outputPath) ||
        fs.statSync(outputPath).size === 0
      ) {
        throw new Error('Audio conversion failed');
      }

      const voiceBuffer = fs.readFileSync(outputPath);

      await message.sock.sendMessage(
        jid,
        {
          audio: voiceBuffer,
          mimetype: 'audio/ogg; codecs=opus',
          ptt: true
        },
        {
          quoted: message.msg || message
        }
      );

    } catch (error) {
      console.error('[VOICEMSG ERROR]', error);

      await sendText(
        message,
        `❌ Voice Note Error:\n${error.message}`
      );

    } finally {
      if (tempDir) {
        fs.rmSync(tempDir, {
          recursive: true,
          force: true
        });
      }
    }
  }
);
