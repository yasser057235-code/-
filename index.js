// SKR Dashboard + Discord Bot
const express = require("express");
const bcrypt = require("bcryptjs");
const fs = require("fs");
const path = require("path");
const { randomUUID } = require("crypto");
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
const UPLOAD_DIR = process.env.UPLOAD_DIR || path.join(DATA_DIR, "uploads");
fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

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
    welcomeImage: "",
    leaveEnabled: false, leaveChannel: "", leaveMessage: "مع السلامة {username}", leaveImage: "",
    antiLinks: false, antiInvites: true, antiSpam: false, spamLimit: 5,
    antiBadWords: false, badWords: ["سب", "كلب", "حمار"], antiBotJoin: true, allowedBotIds: [],
    protectChannels: true, protectMassActions: true,
    autoRoleEnabled: false, autoRoleId: "",
    autoResponseEnabled: false, autoResponses: [],
    autoLineEnabled: false, autoLineChannel: "", autoLineText: "", autoLineImage: "",
    autoReactEnabled: false, autoReactChannel: "", autoReactEmoji: "💙",
    logsEnabled: false, logsChannel: "",
    ticketsEnabled: false, ticketCategory: "", ticketSupportRole: "",
    ticketPanelTitle: "الدعم الفني | SKR",
    ticketPanelDescription: "اضغط الزر لفتح تذكرة خاصة مع فريق الدعم.",
    ticketPanelImage: "", ticketMessage: "أهلاً {user}، اشرح طلبك هنا.",
    ticketTypes: [{
      id: "support",
      name: "الدعم العام",
      description: "افتح تذكرة للتواصل مع فريق الدعم.",
      category: "",
      supportRole: "",
      image: ""
    }],
    imageRelayEnabled: false, imageRelaySource: "", imageRelayDestination: "", imageRelayImage: "",
    levelsEnabled: false, protectionEnabled: false, selfRoles: []
  };
}
function settingsFor(guildId) {
  const existing = db.guilds[guildId] || {};
  db.guilds[guildId] = { ...defaultSettings(), ...existing };
  if (!Array.isArray(existing.ticketTypes) || existing.ticketTypes.length === 0) {
    db.guilds[guildId].ticketTypes = [{
      ...defaultSettings().ticketTypes[0],
      category: existing.ticketCategory || "",
      supportRole: existing.ticketSupportRole || ""
    }];
  }
  return db.guilds[guildId];
}
function safeText(value, max = 1500) {
  return String(value ?? "").slice(0, max);
}
function safeImageUrl(value) {
  const text = safeText(value, 500).trim();
  if (!text) return "";
  try {
    const url = new URL(text);
    return url.protocol === "https:" && !url.username && !url.password ? url.toString() : null;
  } catch {
    return null;
  }
}
app.set("trust proxy", 1);
app.use((req, res, next) => {
  if (req.path === "/api/uploads") return next();
  return express.json({ limit: "100kb" })(req, res, next);
});
app.use(express.static(path.join(__dirname, "public")));
app.use("/uploads", express.static(UPLOAD_DIR, { immutable: true, maxAge: "1y" }));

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
      const embed = new EmbedBuilder()
        .setColor(0x2583e8)
        .setDescription(fillMessage(s.welcomeMessage, member));
      if (s.welcomeImage) embed.setImage(s.welcomeImage);
      await channel.send({ embeds: [embed] }).catch(() => {});
    }
  }
  await sendLog(member.guild, `دخل العضو ${member.user.tag}`);
});

client.on("guildMemberRemove", async member => {
  const s = settingsFor(member.guild.id);
  if (s.leaveEnabled && s.leaveChannel) {
    const channel = member.guild.channels.cache.get(s.leaveChannel);
    if (channel && channel.isTextBased()) {
      const embed = new EmbedBuilder()
        .setColor(0x64748b)
        .setDescription(safeText(s.leaveMessage).replaceAll("{username}", member.user.username));
      if (s.leaveImage) embed.setImage(s.leaveImage);
      await channel.send({ embeds: [embed] }).catch(() => {});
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
  if (s.autoLineEnabled && s.autoLineChannel === message.channel.id && s.autoLineImage) {
    await message.channel.send({
      embeds: [new EmbedBuilder().setImage(s.autoLineImage)]
    }).catch(error => console.error("Auto image failed:", error.message));
  }
  if (s.autoReactEnabled && s.autoReactChannel === message.channel.id && s.autoReactEmoji) {
    await message.react(s.autoReactEmoji).catch(() => {});
  }
  if (s.imageRelayEnabled && s.imageRelaySource === message.channel.id &&
      s.imageRelayDestination && s.imageRelayImage) {
    const destination = message.guild.channels.cache.get(s.imageRelayDestination);
    if (destination?.isTextBased()) {
      await destination.send({ embeds: [new EmbedBuilder().setImage(s.imageRelayImage)] })
        .catch(error => console.error("Image relay failed:", error.message));
    }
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
      const s = settingsFor(interaction.guildId);
      const ticketTypes = s.ticketTypes.slice(0, 25);
      const rows = [];
      for (let i = 0; i < ticketTypes.length; i += 5) {
        rows.push(new ActionRowBuilder().addComponents(ticketTypes.slice(i, i + 5).map(type =>
          new ButtonBuilder()
            .setCustomId(`skr_ticket:${type.id}`)
            .setLabel(safeText(type.name, 80) || "فتح تذكرة")
            .setEmoji("🎫")
            .setStyle(ButtonStyle.Primary)
        )));
      }
      const panel = new EmbedBuilder()
        .setTitle(safeText(s.ticketPanelTitle, 256) || "الدعم الفني | SKR")
        .setDescription([
          safeText(s.ticketPanelDescription, 1000),
          ...ticketTypes.map(type => `**${safeText(type.name, 80)}** — ${safeText(type.description, 200)}`)
        ].filter(Boolean).join("\n\n").slice(0, 4000))
        .setColor(0x2583e8);
      if (s.ticketPanelImage) panel.setImage(s.ticketPanelImage);
      await interaction.channel.send({
        embeds: [panel],
        components: rows
      });
      await interaction.reply({ content: "تم إرسال لوحة التذاكر.", ephemeral: true });
    }
  }

  if (interaction.isButton() &&
      (interaction.customId === "skr_open_ticket" || interaction.customId.startsWith("skr_ticket:"))) {
    const s = settingsFor(interaction.guildId);
    if (!s.ticketsEnabled) {
      return interaction.reply({ content: "نظام التذاكر غير مفعل.", ephemeral: true });
    }
    const typeId = interaction.customId === "skr_open_ticket"
      ? s.ticketTypes[0]?.id
      : interaction.customId.slice("skr_ticket:".length);
    const ticketType = s.ticketTypes.find(type => type.id === typeId);
    if (!ticketType) return interaction.reply({ content: "نوع التذكرة غير موجود.", ephemeral: true });
    const existing = interaction.guild.channels.cache.find(
      channel => channel.name === `ticket-${interaction.user.id}`
    );
    if (existing) return interaction.reply({ content: `لديك تذكرة مفتوحة: ${existing}`, ephemeral: true });

    try {
      const overwrites = [
        { id: interaction.guild.id, deny: [PermissionFlagsBits.ViewChannel] },
        { id: interaction.user.id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages] }
      ];
      const supportRole = ticketType.supportRole || s.ticketSupportRole;
      if (supportRole) {
        overwrites.push({
          id: supportRole,
          allow: [
            PermissionFlagsBits.ViewChannel,
            PermissionFlagsBits.SendMessages,
            PermissionFlagsBits.ReadMessageHistory
          ]
        });
      }
      const channel = await interaction.guild.channels.create({
        name: `ticket-${interaction.user.id}`,
        type: ChannelType.GuildText,
        parent: ticketType.category || s.ticketCategory || null,
        topic: `skr-ticket:${ticketType.id}`,
        permissionOverwrites: overwrites
      });
      const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId("skr_close_ticket").setLabel("إغلاق التذكرة").setStyle(ButtonStyle.Danger)
      );
      const ticketEmbed = new EmbedBuilder()
        .setColor(0x2583e8)
        .setTitle(safeText(ticketType.name, 256))
        .setDescription(`${safeText(ticketType.description, 500)}\n\n${safeText(s.ticketMessage, 3000).replaceAll("{user}", `<@${interaction.user.id}>`)}`);
      if (ticketType.image || s.ticketPanelImage) ticketEmbed.setImage(ticketType.image || s.ticketPanelImage);
      await channel.send({ embeds: [ticketEmbed], components: [row] });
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
    const ticketTypeId = interaction.channel.topic?.startsWith("skr-ticket:")
      ? interaction.channel.topic.slice("skr-ticket:".length)
      : "";
    const ticketType = s.ticketTypes.find(type => type.id === ticketTypeId);
    const supportRole = ticketType?.supportRole || s.ticketSupportRole;
    const closeAllowed =
      interaction.user.id === ownerId ||
      interaction.memberPermissions?.has(PermissionFlagsBits.Administrator) ||
      (supportRole && interaction.member?.roles?.cache?.has(supportRole));
    if (!closeAllowed) {
      return interaction.reply({ content: "ليس لديك صلاحية إغلاق هذه التذكرة.", ephemeral: true });
    }
    await interaction.reply({ content: "سيتم إغلاق التذكرة خلال 3 ثوانٍ." });
    setTimeout(() => interaction.channel.delete().catch(() => {}), 3000);
  }
});

app.get("/api/status", (req, res) => res.json({
  publicAccess: true,
  botReady: client.isReady(),
  botName: client.user?.tag || null,
  botId: client.user?.id || null
}));

const uploadAttempts = new Map();
app.post("/api/uploads", express.json({ limit: "6mb" }), async (req, res) => {
  const now = Date.now();
  const ip = req.ip || req.socket.remoteAddress || "unknown";
  const recent = (uploadAttempts.get(ip) || []).filter(timestamp => now - timestamp < 60 * 60 * 1000);
  if (recent.length >= 10) return res.status(429).json({ error: "وصلت لحد رفع الصور، حاول لاحقًا." });
  recent.push(now);
  uploadAttempts.set(ip, recent);
  if (uploadAttempts.size > 1000) {
    for (const [address, timestamps] of uploadAttempts) {
      if (!timestamps.some(timestamp => now - timestamp < 60 * 60 * 1000)) uploadAttempts.delete(address);
    }
  }

  const dataUrl = req.body?.data;
  const match = typeof dataUrl === "string"
    ? dataUrl.match(/^data:image\/(?:png|jpeg|webp|gif);base64,([A-Za-z0-9+/]+={0,2})$/)
    : null;
  if (!match) return res.status(400).json({ error: "ارفع صورة PNG أو JPG أو WEBP أو GIF فقط." });

  const buffer = Buffer.from(match[1], "base64");
  if (!buffer.length || buffer.length > 4 * 1024 * 1024) {
    return res.status(413).json({ error: "حجم الصورة يجب ألا يتجاوز 4 ميجابايت." });
  }
  const formats = [
    { ext: "png", type: "image/png", valid: buffer.subarray(0, 8).toString("hex") === "89504e470d0a1a0a" },
    { ext: "jpg", type: "image/jpeg", valid: buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff },
    { ext: "gif", type: "image/gif", valid: buffer.subarray(0, 4).toString() === "GIF8" },
    { ext: "webp", type: "image/webp", valid: buffer.subarray(0, 4).toString() === "RIFF" && buffer.subarray(8, 12).toString() === "WEBP" }
  ];
  const format = formats.find(item => item.valid);
  if (!format) return res.status(400).json({ error: "محتوى الملف لا يطابق صيغة صورة مدعومة." });

  try {
    const filename = `${randomUUID()}.${format.ext}`;
    await fs.promises.writeFile(path.join(UPLOAD_DIR, filename), buffer, { flag: "wx" });
    const baseUrl = (process.env.PUBLIC_BASE_URL || `${req.protocol}://${req.get("host")}`).replace(/\/+$/, "");
    res.status(201).json({ url: `${baseUrl}/uploads/${filename}`, type: format.type });
  } catch (error) {
    console.error("Image upload failed:", error.message);
    res.status(500).json({ error: "تعذر حفظ الصورة. تحقق من مساحة التخزين." });
  }
});

app.get("/api/guilds", (req, res) => {
  const guilds = client.guilds.cache.map(guild => ({
    id: guild.id,
    name: guild.name,
    icon: guild.iconURL({ size: 64 })
  }));
  res.json(guilds);
});

app.get("/api/settings/:guildId", (req, res) => {
  if (!client.guilds.cache.has(req.params.guildId)) {
    return res.status(404).json({ error: "البوت ليس في هذا السيرفر." });
  }
  res.json(settingsFor(req.params.guildId));
});

app.put("/api/settings/:guildId", (req, res) => {
  const guildId = req.params.guildId;
  if (!client.guilds.cache.has(guildId)) {
    return res.status(404).json({ error: "البوت ليس في هذا السيرفر." });
  }
  const current = settingsFor(guildId);
  const body = req.body || {};
  const defaults = defaultSettings();
  const imageFields = ["welcomeImage", "leaveImage", "ticketPanelImage", "imageRelayImage", "autoLineImage"];
  for (const field of imageFields) {
    if (field in body && safeImageUrl(body[field]) === null) {
      return res.status(400).json({ error: `${field} يجب أن يكون رابط صورة يبدأ بـ HTTPS.` });
    }
  }
  for (const key of Object.keys(defaults)) {
    if (!(key in body)) continue;
    const defaultValue = defaults[key];
    if (typeof defaultValue === "boolean" && typeof body[key] !== "boolean") {
      return res.status(400).json({ error: `قيمة الإعداد ${key} غير صالحة.` });
    }
    if (typeof defaultValue === "string" && typeof body[key] !== "string") {
      return res.status(400).json({ error: `قيمة الإعداد ${key} غير صالحة.` });
    }
    if (Array.isArray(defaultValue) && !Array.isArray(body[key])) {
      return res.status(400).json({ error: `قيمة الإعداد ${key} غير صالحة.` });
    }
    if (typeof defaultValue === "number" &&
        (typeof body[key] !== "number" || !Number.isFinite(body[key]))) {
      return res.status(400).json({ error: `قيمة الإعداد ${key} غير صالحة.` });
    }
    current[key] = imageFields.includes(key) ? safeImageUrl(body[key]) : body[key];
  }
  for (const key of ["welcomeMessage", "leaveMessage", "ticketPanelTitle", "ticketPanelDescription", "ticketMessage"]) {
    const limit = key === "ticketPanelTitle" ? 256 :
      key === "ticketPanelDescription" || key === "ticketMessage" ? 4000 : 1800;
    current[key] = safeText(current[key], limit);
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
  const typeIds = new Set();
  const ticketTypes = Array.isArray(current.ticketTypes) ? current.ticketTypes.slice(0, 25) : [];
  if (ticketTypes.some(type => !type || typeof type !== "object" || Array.isArray(type))) {
    return res.status(400).json({ error: "أحد خيارات التذاكر غير صالح." });
  }
  if (ticketTypes.some(type => safeImageUrl(type.image) === null)) {
    return res.status(400).json({ error: "صورة أحد خيارات التذاكر يجب أن تكون رابط HTTPS." });
  }
  if (ticketTypes.some(type =>
    (type.category && !/^\d{15,25}$/.test(String(type.category))) ||
    (type.supportRole && !/^\d{15,25}$/.test(String(type.supportRole)))
  )) {
    return res.status(400).json({ error: "تصنيف أو رتبة أحد خيارات التذاكر غير صالح." });
  }
  current.ticketTypes = ticketTypes.map((type, index) => {
    const image = safeImageUrl(type?.image);
    let id = safeText(type?.id, 64);
    if (!/^[a-zA-Z0-9_-]{1,64}$/.test(id) || typeIds.has(id)) id = randomUUID();
    typeIds.add(id);
    return {
      id,
      name: safeText(type?.name, 80).trim() || `تذكرة ${index + 1}`,
      description: safeText(type?.description, 200),
      category: safeText(type?.category, 25),
      supportRole: safeText(type?.supportRole, 25),
      image
    };
  });
  if (current.ticketTypes.length === 0) {
    return res.status(400).json({ error: "أضف خيار تذكرة واحدًا على الأقل." });
  }
  save();
  res.json({ ok: true, settings: current });
});

app.get("/api/channels/:guildId", (req, res) => {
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

app.get("/api/roles/:guildId", (req, res) => {
  const guild = client.guilds.cache.get(req.params.guildId);
  if (!guild) return res.status(404).json({ error: "السيرفر غير موجود" });
  res.json(guild.roles.cache
    .filter(role => role.id !== guild.id && !role.managed)
    .map(role => ({ id: role.id, name: role.name }))
  );
});

app.post("/api/password", async (req, res) => {
  const oldPassword = safeText(req.body.oldPassword, 200);
  const newPassword = safeText(req.body.newPassword, 200);
  if (!db.passwordHash && process.env.OWNER_PASSWORD) {
    db.passwordHash = await bcrypt.hash(process.env.OWNER_PASSWORD, 10);
  }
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
