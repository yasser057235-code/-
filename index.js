// SKR Dashboard + Discord Bot
const express = require("express");
const session = require("express-session");
const bcrypt = require("bcryptjs");
const fs = require("fs");
const path = require("path");
const {
  Client, GatewayIntentBits, Partials, REST, Routes,
  SlashCommandBuilder, PermissionFlagsBits, ChannelType,
  ActionRowBuilder, ButtonBuilder, ButtonStyle,
  EmbedBuilder, AuditLogEvent
} = require("discord.js");

const app = express();
const PORT = process.env.PORT || 3000;
const DATA_DIR = path.join(__dirname, "data");
const DATA_FILE = path.join(DATA_DIR, "settings.json");
fs.mkdirSync(DATA_DIR, { recursive: true });

function readData() {
  try {
    return JSON.parse(fs.readFileSync(DATA_FILE, "utf8"));
  } catch {
    return { passwordHash: null, guilds: {} };
  }
}

let db = readData();
function save() {
  fs.writeFileSync(DATA_FILE, JSON.stringify(db, null, 2));
}
function defaultSettings() {
  return {
    welcomeEnabled: false, welcomeChannel: "", welcomeMessage: "ياهلا {user} نورت السيرفر",
    leaveEnabled: false, leaveChannel: "", leaveMessage: "مع السلامة {username}",
    antiLinks: false, antiInvites: true, antiSpam: false, spamLimit: 5,
    antiBadWords: false, badWords: ["سب", "كلب", "حمار"], antiBotJoin: true, allowedBotIds: [],
    protectChannels: true, protectMassActions: true,
    autoRoleEnabled: false, autoRoleId: "",
    autoResponseEnabled: false, autoResponses: [],
    autoLineEnabled: false, autoLineChannel: "", autoLineText: "━━━━━━━━━━━━━━━━",
    autoReactEnabled: false, autoReactChannel: "", autoReactEmoji: "💙",
    logsEnabled: false, logsChannel: "",
    ticketsEnabled: false, ticketCategory: "", ticketSupportRole: "",
    levelsEnabled: false, protectionEnabled: false, selfRoles: []
  };
}
function settingsFor(guildId) {
  if (!db.guilds[guildId]) db.guilds[guildId] = defaultSettings();
  return db.guilds[guildId];
}
function safeText(value, max = 1500) {
  return String(value ?? "").slice(0, max);
}
function isOwner(req) {
  return req.session && req.session.owner === true;
}
function auth(req, res, next) {
  if (!isOwner(req)) return res.status(401).json({ error: "سجل الدخول أولاً" });
  next();
}

app.use(express.json({ limit: "100kb" }));
app.use(session({
  name: "skr.sid",
  secret: process.env.SESSION_SECRET || "change-this-session-secret-before-deploy",
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    maxAge: 12 * 60 * 60 * 1000
  }
}));
app.use(express.static(path.join(__dirname, "public")));

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.GuildModeration
  ],
  partials: [Partials.Channel, Partials.Message, Partials.GuildMember]
});

const spam = new Map();
function fillMessage(template, member) {
  return safeText(template, 1800)
    .replaceAll("{user}", `<@${member.id}>`)
    .replaceAll("{username}", member.user.username)
    .replaceAll("{server}", member.guild.name);
}
async function sendLog(guild, text) {
  const s = settingsFor(guild.id);
  if (!s.logsEnabled || !s.logsChannel) return;
  const channel = guild.channels.cache.get(s.logsChannel);
  if (channel && channel.isTextBased()) {
    await channel.send({
      embeds: [new EmbedBuilder().setColor(0x2583e8).setDescription(text).setTimestamp()]
    }).catch(() => {});
  }
}
async function findAuditEntry(guild, action, targetId) {
  try {
    const logs = await guild.fetchAuditLogs({ type: action, limit: 6 });
    return logs.entries.find(entry =>
      (!targetId || entry.target?.id === targetId) &&
      Date.now() - entry.createdTimestamp < 15000
    ) || null;
  } catch {
    return null;
  }
}

client.once("ready", async () => {
  console.log(`SKR ready as ${client.user.tag}`);
  const commands = [
    new SlashCommandBuilder().setName("ban").setDescription("حظر عضو").addUserOption(option =>
      option.setName("member").setDescription("العضو").setRequired(true)).addStringOption(option =>
      option.setName("reason").setDescription("السبب")),
    new SlashCommandBuilder().setName("kick").setDescription("طرد عضو").addUserOption(option =>
      option.setName("member").setDescription("العضو").setRequired(true)).addStringOption(option =>
      option.setName("reason").setDescription("السبب")),
    new SlashCommandBuilder().setName("clear").setDescription("حذف رسائل").addIntegerOption(option =>
      option.setName("amount").setDescription("العدد").setMinValue(1).setMaxValue(100).setRequired(true)),
    new SlashCommandBuilder().setName("timeout").setDescription("إسكات عضو").addUserOption(option =>
      option.setName("member").setDescription("العضو").setRequired(true)).addIntegerOption(option =>
      option.setName("minutes").setDescription("المدة بالدقائق").setMinValue(1).setMaxValue(40320).setRequired(true)),
    new SlashCommandBuilder().setName("ticket-panel").setDescription("إرسال لوحة التذاكر")
  ].map(command => command.setDefaultMemberPermissions(PermissionFlagsBits.Administrator).toJSON());

  try {
    const rest = new REST({ version: "10" }).setToken(process.env.DISCORD_TOKEN);
    await rest.put(Routes.applicationCommands(client.user.id), { body: commands });
    console.log("Slash commands registered");
  } catch (error) {
    console.error("Command registration:", error.message);
  }
});

client.on("guildMemberAdd", async member => {
  const s = settingsFor(member.guild.id);
  if (member.user.bot && s.antiBotJoin &&
      !(Array.isArray(s.allowedBotIds) && s.allowedBotIds.includes(member.id))) {
    await member.kick("SKR Anti-Bot").catch(() => {});
    await sendLog(member.guild, `تم رفض دخول بوت غير مصرح به: ${member.user.tag}`);
    return;
  }
  if (s.autoRoleEnabled && s.autoRoleId) {
    const role = member.guild.roles.cache.get(s.autoRoleId);
    if (role) await member.roles.add(role).catch(() => {});
  }
  if (s.welcomeEnabled && s.welcomeChannel) {
    const channel = member.guild.channels.cache.get(s.welcomeChannel);
    if (channel && channel.isTextBased()) {
      await channel.send(fillMessage(s.welcomeMessage, member)).catch(() => {});
    }
  }
  await sendLog(member.guild, `دخل العضو ${member.user.tag}`);
});

client.on("guildMemberRemove", async member => {
  const s = settingsFor(member.guild.id);
  if (s.leaveEnabled && s.leaveChannel) {
    const channel = member.guild.channels.cache.get(s.leaveChannel);
    if (channel && channel.isTextBased()) {
      await channel.send(safeText(s.leaveMessage).replaceAll("{username}", member.user.username)).catch(() => {});
    }
  }
  await sendLog(member.guild, `غادر العضو ${member.user.tag}`);
});

client.on("messageDelete", message => {
  if (message.guild && message.author) {
    sendLog(message.guild, `حذف رسالة من ${message.author.tag}`);
  }
});

client.on("messageUpdate", (oldMessage, newMessage) => {
  if (newMessage.guild && newMessage.author && oldMessage.content !== newMessage.content) {
    sendLog(newMessage.guild, `تعديل رسالة من ${newMessage.author.tag}`);
  }
});

client.on("messageCreate", async message => {
  if (!message.guild || message.author.bot) return;
  const s = settingsFor(message.guild.id);
  const content = message.content || "";
  const member = message.member;

  if (s.antiBadWords && member && !member.permissions.has(PermissionFlagsBits.ManageMessages)) {
    const found = (Array.isArray(s.badWords) ? s.badWords : []).find(word =>
      word && content.toLowerCase().includes(String(word).toLowerCase())
    );
    if (found) {
      await message.delete().catch(() => {});
      await sendLog(message.guild, `حذف رسالة مخالفة من ${message.author.tag}`);
      return;
    }
  }

  if ((s.antiLinks || s.antiInvites) &&
      member && !member.permissions.has(PermissionFlagsBits.ManageMessages)) {
    const url = /(https?:\/\/|www\.)/i.test(content);
    const invite = /(discord\.gg\/|discord\.com\/invite\/)/i.test(content);
    if ((s.antiLinks && url) || (s.antiInvites && invite)) {
      await message.delete().catch(() => {});
      await sendLog(message.guild, `حذف رابط من ${message.author.tag}`);
      return;
    }
  }

  if (s.antiSpam && member && !member.permissions.has(PermissionFlagsBits.ManageMessages)) {
    const key = `${message.guild.id}:${message.author.id}`;
    const now = Date.now();
    const messages = (spam.get(key) || []).filter(timestamp => now - timestamp < 7000);
    messages.push(now);
    spam.set(key, messages);
    if (messages.length >= Math.max(3, Number(s.spamLimit) || 5)) {
      await message.delete().catch(() => {});
      await member.timeout(60_000, "SKR anti-spam").catch(() => {});
      await sendLog(message.guild, `تقييد ${message.author.tag} بسبب السبام`);
      return;
    }
  }

  if (s.autoResponseEnabled && Array.isArray(s.autoResponses)) {
    const match = s.autoResponses.find(item =>
      item && item.trigger &&
      content.toLowerCase() === String(item.trigger).toLowerCase()
    );
    if (match) await message.reply(safeText(match.reply, 1800)).catch(() => {});
  }
  if (s.autoLineEnabled && s.autoLineChannel === message.channel.id && s.autoLineText) {
    await message.channel.send(safeText(s.autoLineText, 300)).catch(() => {});
  }
  if (s.autoReactEnabled && s.autoReactChannel === message.channel.id && s.autoReactEmoji) {
    await message.react(s.autoReactEmoji).catch(() => {});
  }
});

client.on("channelUpdate", async (oldChannel, newChannel) => {
  if (!newChannel.guild || oldChannel.name === newChannel.name) return;
  const s = settingsFor(newChannel.guild.id);
  if (!s.protectChannels) return;
  const entry = await findAuditEntry(newChannel.guild, AuditLogEvent.ChannelUpdate, newChannel.id);
  if (entry?.executor && entry.executor.id !== newChannel.guild.ownerId) {
    await newChannel.setName(oldChannel.name, "SKR protection").catch(() => {});
  }
});

client.on("channelDelete", async channel => {
  if (!channel.guild) return;
  const s = settingsFor(channel.guild.id);
  if (!s.protectChannels) return;
  const entry = await findAuditEntry(channel.guild, AuditLogEvent.ChannelDelete, channel.id);
  if (!entry?.executor || entry.executor.id === channel.guild.ownerId) return;
  try {
    await channel.guild.channels.create({
      name: channel.name,
      type: channel.type,
      parent: channel.parentId || null,
      reason: "SKR channel protection"
    });
  } catch (error) {
    console.error("Could not restore deleted channel:", error.message);
  }
});

client.on("interactionCreate", async interaction => {
  if (interaction.isChatInputCommand()) {
    if (!interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)) {
      return interaction.reply({ content: "هذا الأمر مخصص للـ Administrator فقط.", ephemeral: true });
    }
    const { commandName } = interaction;
    if (commandName === "ban" || commandName === "kick") {
      const user = interaction.options.getUser("member");
      const target = await interaction.guild.members.fetch(user.id).catch(() => null);
      if (!target) return interaction.reply({ content: "ما قدرت ألقى العضو.", ephemeral: true });
      const reason = interaction.options.getString("reason") || "بدون سبب";
      try {
        if (commandName === "ban") await target.ban({ reason });
        else await target.kick(reason);
        await interaction.reply({ content: `تم ${commandName === "ban" ? "حظر" : "طرد"} ${user.tag}` });
      } catch {
        await interaction.reply({ content: "تعذر التنفيذ، تحقق من صلاحيات البوت وترتيب الرتب.", ephemeral: true });
      }
    } else if (commandName === "clear") {
      const amount = interaction.options.getInteger("amount");
      const deleted = await interaction.channel.bulkDelete(amount, true).catch(() => null);
      await interaction.reply({
        content: deleted ? `حذفت ${deleted.size} رسالة.` : "تعذر حذف الرسائل.",
        ephemeral: true
      });
    } else if (commandName === "timeout") {
      const user = interaction.options.getUser("member");
      const minutes = interaction.options.getInteger("minutes");
      const target = await interaction.guild.members.fetch(user.id).catch(() => null);
      if (!target) return interaction.reply({ content: "ما قدرت ألقى العضو.", ephemeral: true });
      try {
        await target.timeout(minutes * 60000, `بواسطة ${interaction.user.tag}`);
        await interaction.reply({ content: `تم إسكات ${user.tag} لمدة ${minutes} دقيقة.` });
      } catch {
        await interaction.reply({ content: "تعذر التنفيذ، تحقق من الصلاحيات.", ephemeral: true });
      }
    } else if (commandName === "ticket-panel") {
      const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId("skr_open_ticket")
          .setLabel("فتح تذكرة")
          .setEmoji("🎫")
          .setStyle(ButtonStyle.Primary)
      );
      await interaction.channel.send({
        embeds: [new EmbedBuilder()
          .setTitle("الدعم الفني | SKR")
          .setDescription("اضغط الزر لفتح تذكرة خاصة.")
          .setColor(0x2583e8)],
        components: [row]
      });
      await interaction.reply({ content: "تم إرسال لوحة التذاكر.", ephemeral: true });
    }
  }

  if (interaction.isButton() && interaction.customId === "skr_open_ticket") {
    const s = settingsFor(interaction.guildId);
    if (!s.ticketsEnabled) {
      return interaction.reply({ content: "نظام التذاكر غير مفعل.", ephemeral: true });
    }
    const existing = interaction.guild.channels.cache.find(
      channel => channel.name === `ticket-${interaction.user.id}`
    );
    if (existing) return interaction.reply({ content: `لديك تذكرة مفتوحة: ${existing}`, ephemeral: true });

    try {
      const overwrites = [
        { id: interaction.guild.id, deny: [PermissionFlagsBits.ViewChannel] },
        { id: interaction.user.id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages] }
      ];
      if (s.ticketSupportRole) {
        overwrites.push({
          id: s.ticketSupportRole,
          allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages]
        });
      }
      const channel = await interaction.guild.channels.create({
        name: `ticket-${interaction.user.id}`,
        type: ChannelType.GuildText,
        parent: s.ticketCategory || null,
        permissionOverwrites: overwrites
      });
      const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId("skr_close_ticket").setLabel("إغلاق التذكرة").setStyle(ButtonStyle.Danger)
      );
      await channel.send({ content: `أهلاً ${interaction.user}`, components: [row] });
      await interaction.reply({ content: `تم فتح تذكرتك: ${channel}`, ephemeral: true });
    } catch {
      await interaction.reply({ content: "تعذر فتح التذكرة.", ephemeral: true });
    }
  }

  if (interaction.isButton() && interaction.customId === "skr_close_ticket") {
    if (!interaction.channel?.name?.startsWith("ticket-")) {
      return interaction.reply({ content: "هذا ليس روم تذكرة.", ephemeral: true });
    }
    const ownerId = interaction.channel.name.slice("ticket-".length);
    const s = settingsFor(interaction.guildId);
    const closeAllowed =
      interaction.user.id === ownerId ||
      interaction.memberPermissions?.has(PermissionFlagsBits.Administrator) ||
      (s.ticketSupportRole && interaction.member?.roles?.cache?.has(s.ticketSupportRole));
    if (!closeAllowed) {
      return interaction.reply({ content: "ليس لديك صلاحية إغلاق هذه التذكرة.", ephemeral: true });
    }
    await interaction.reply({ content: "سيتم إغلاق التذكرة خلال 3 ثوانٍ." });
    setTimeout(() => interaction.channel.delete().catch(() => {}), 3000);
  }
});

app.get("/api/status", (req, res) => res.json({
  loggedIn: isOwner(req),
  botReady: client.isReady(),
  botName: client.user?.tag || null,
  botId: client.user?.id || null
}));

app.post("/api/login", async (req, res) => {
  const password = safeText(req.body.password, 200);
  if (!db.passwordHash) {
    if (!process.env.OWNER_PASSWORD) {
      return res.status(503).json({ error: "عيّن OWNER_PASSWORD في إعدادات الاستضافة أولاً." });
    }
    db.passwordHash = await bcrypt.hash(process.env.OWNER_PASSWORD, 10);
    save();
  }
  if (await bcrypt.compare(password, db.passwordHash)) {
    req.session.owner = true;
    return res.json({ ok: true });
  }
  return res.status(401).json({ error: "كلمة المرور غير صحيحة." });
});

app.post("/api/logout", (req, res) => req.session.destroy(() => res.json({ ok: true })));

app.get("/api/guilds", auth, (req, res) => {
  const guilds = client.guilds.cache.map(guild => ({
    id: guild.id,
    name: guild.name,
    icon: guild.iconURL({ size: 64 })
  }));
  res.json(guilds);
});

app.get("/api/settings/:guildId", auth, (req, res) => {
  if (!client.guilds.cache.has(req.params.guildId)) {
    return res.status(404).json({ error: "البوت ليس في هذا السيرفر." });
  }
  res.json(settingsFor(req.params.guildId));
});

app.put("/api/settings/:guildId", auth, (req, res) => {
  const guildId = req.params.guildId;
  if (!client.guilds.cache.has(guildId)) {
    return res.status(404).json({ error: "البوت ليس في هذا السيرفر." });
  }
  const current = settingsFor(guildId);
  const body = req.body || {};
  for (const key of Object.keys(defaultSettings())) {
    if (key in body) current[key] = body[key];
  }
  current.badWords = Array.isArray(current.badWords)
    ? current.badWords.slice(0, 100).map(word => safeText(word, 60)).filter(Boolean)
    : [];
  current.allowedBotIds = Array.isArray(current.allowedBotIds)
    ? current.allowedBotIds.slice(0, 100).map(id => safeText(id, 30)).filter(id => /^\d{15,25}$/.test(id))
    : [];
  current.spamLimit = Math.max(3, Math.min(20, Number(current.spamLimit) || 5));
  current.autoResponses = Array.isArray(current.autoResponses)
    ? current.autoResponses.slice(0, 50).map(item => ({
        trigger: safeText(item?.trigger, 100),
        reply: safeText(item?.reply, 1800)
      })).filter(item => item.trigger && item.reply)
    : [];
  save();
  res.json({ ok: true, settings: current });
});

app.get("/api/channels/:guildId", auth, (req, res) => {
  const guild = client.guilds.cache.get(req.params.guildId);
  if (!guild) return res.status(404).json({ error: "السيرفر غير موجود" });
  res.json(guild.channels.cache
    .filter(channel =>
      channel.type === ChannelType.GuildText ||
      channel.type === ChannelType.GuildAnnouncement ||
      channel.type === ChannelType.GuildCategory
    )
    .map(channel => ({ id: channel.id, name: channel.name, type: channel.type }))
  );
});

app.get("/api/roles/:guildId", auth, (req, res) => {
  const guild = client.guilds.cache.get(req.params.guildId);
  if (!guild) return res.status(404).json({ error: "السيرفر غير موجود" });
  res.json(guild.roles.cache
    .filter(role => role.id !== guild.id && !role.managed)
    .map(role => ({ id: role.id, name: role.name }))
  );
});

app.post("/api/password", auth, async (req, res) => {
  const oldPassword = safeText(req.body.oldPassword, 200);
  const newPassword = safeText(req.body.newPassword, 200);
  if (!newPassword || newPassword.length < 8) {
    return res.status(400).json({ error: "كلمة المرور الجديدة يجب أن تكون 8 أحرف على الأقل." });
  }
  if (!db.passwordHash || !(await bcrypt.compare(oldPassword, db.passwordHash))) {
    return res.status(401).json({ error: "كلمة المرور الحالية غير صحيحة." });
  }
  db.passwordHash = await bcrypt.hash(newPassword, 10);
  save();
  res.json({ ok: true });
});

app.get("*", (req, res) => res.sendFile(path.join(__dirname, "public", "index.html")));

app.listen(PORT, () => console.log(`SKR dashboard listening on ${PORT}`));

if (!process.env.DISCORD_TOKEN) {
  console.warn("Missing DISCORD_TOKEN environment variable");
} else {
  client.login(process.env.DISCORD_TOKEN).catch(error =>
    console.error("Discord login failed:", error.message)
  );
}
