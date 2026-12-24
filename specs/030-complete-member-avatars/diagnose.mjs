import { Api, TelegramClient, utils } from 'telegram';
import { StringSession } from 'telegram/sessions/index.js';
import { LogLevel } from 'telegram/extensions/Logger.js';
const fixture = JSON.parse(process.env.AVATAR_PROBE_FIXTURE);
const client = new TelegramClient(new StringSession(process.env.TELEGRAM_SESSION_STRING), Number(process.env.TELEGRAM_API_ID), process.env.TELEGRAM_API_HASH,
  { connectionRetries: 1, requestRetries: 1, autoReconnect: false, floodSleepThreshold: 0, receiveUpdates: false });
client.setLogLevel(LogLevel.NONE);
const code = error => /^[A-Z0-9_]+$/.test(error?.errorMessage ?? '') ? error.errorMessage : error?.name ?? 'ERROR';
const describe = user => user instanceof Api.User ? { kind: user.className, min: Boolean(user.min), deleted: Boolean(user.deleted), photo: user.photo?.className ?? null, accessHashPresent: Boolean(user.accessHash) } : { kind: user?.className ?? null };
const deadline = setTimeout(() => { console.log(JSON.stringify({ deadlineExceeded: true })); process.exit(2); }, 150000);
try {
  await client.connect();
  const me = await client.getMe();
  if (me.id.toString() !== fixture.account) throw Error('ACCOUNT_MISMATCH');
  await client.getDialogs({ limit: 100 });
  const peer = await client.getInputEntity(fixture.chatId);
  const messages = await client.getMessages(peer, { ids: fixture.members.map(m => m.messageId) });
  const results = [];
  for (const member of fixture.members) {
    const message = messages.find(m => m.id === member.messageId);
    const row = { userId: member.userId, messageId: member.messageId, messageKind: message?.className ?? null };
    if (message instanceof Api.Message) {
      row.peerMatches = Number(utils.getPeerId(message.peerId)) === fixture.chatId;
      row.senderMatches = message.fromId instanceof Api.PeerUser && message.fromId.userId.toString() === String(member.userId);
      row.protected = Boolean(message.noforwards);
      const sender = await message.getSender(); row.sender = describe(sender);
      if (row.peerMatches && row.senderMatches && !row.protected && sender instanceof Api.User) {
        const input = new Api.InputUserFromMessage({ peer, msgId: message.id, userId: sender.id });
        try { const fresh = await client.invoke(new Api.users.GetUsers({ id: [input] })); row.fresh = describe(fresh[0]); }
        catch (error) { row.freshError = code(error); }
        try {
          const full = await client.invoke(new Api.users.GetFullUser({ id: input }));
          row.full = { personalPhoto: full.fullUser.personalPhoto?.className ?? null, profilePhoto: full.fullUser.profilePhoto?.className ?? null, fallbackPhoto: full.fullUser.fallbackPhoto?.className ?? null };
        } catch (error) { row.fullError = code(error); }
      }
    }
    results.push(row); console.log(JSON.stringify(row));
  }
  console.log(JSON.stringify({ complete: true, count: results.length, readOnly: true }));
} finally { clearTimeout(deadline); await client.disconnect(); await client.destroy(); }
