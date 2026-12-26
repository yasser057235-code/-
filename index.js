// SKR Dashboard + Discord Bot
const express = require("express");
const bcrypt = require("bcryptjs");
const fs = require("fs");
const path = require("path");
const { randomUUID, randomBytes } = require("crypto");
const {
  Client, GatewayIntentBits, Partials, REST, Routes,
  SlashCommandBuilder, PermissionFlagsBits, ChannelType,
  ActionRowBuilder, ButtonBuilder, ButtonStyle,
  EmbedBuilder, AuditLogEvent,
  ModalBuilder, TextInputBuilder, TextInputStyle,
  AttachmentBuilder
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
    return { avatarPasswordHash: null, guilds: {} };
  }
}

let db = readData();
if (!Object.prototype.hasOwnProperty.call(db, "avatarPasswordHash")) {
  db.avatarPasswordHash = null;
}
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
    profileDropEnabled: false, profileDropChannel: "", profileDropType: "mixed",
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
    customCommands: [],
    levelsEnabled: false, protectionEnabled: false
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
const ticketCounters = new Map();
const lastProfileDrop = new Map();
let profileDropTimer;

function randomRealProfileUrl(type) {
  let category = type;
  if (type === "mixed") category = randomBytes(1)[0] % 2 ? "men" : "women";
  if (type === "couples") category = randomBytes(1)[0] % 2 ? "men" : "women";
  const index = randomBytes(1)[0] % 100;
  return `https://randomuser.me/api/portraits/${category}/${index}.jpg`;
}

function randomBannerUrl() {
  const banners = [
    "photo-1500530855697-b586d89ba3ee",
    "photo-1470770841072-f978cf4d019e",
    "photo-1500534314209-a25ddb2bd429",
    "photo-1519608487953-e999c86e7455",
    "photo-1493246507139-91e8fad9978e",
    "photo-1517836357463-d25dfeac3438",
    "photo-1515886657613-9f3515b0c78f",
    "photo-1529626455594-4ff0802cfb7e"
  ];
  const photo = banners[randomBytes(1)[0] % banners.length];
  return `https://images.unsplash.com/${photo}?auto=format&fit=crop&w=960&h=540&q=82`;
}

function makeProfileEmbeds(type) {
  const count = type === "couples" ? 2 : 1;
  const embeds = [];
  for (let i = 0; i < count; i++) {
    const profileType = type === "couples"
      ? (i === 0 ? "men" : "women")
      : type;
    embeds.push(new EmbedBuilder()
      .setColor(0x398bff)
      .setTitle(type === "couples" ? `طقم كبلز • ${i + 1}` : "صورة بروفايل عشوائية")
      .setImage(randomRealProfileUrl(profileType))
      .setFooter({ text: "صورة عن بورتريه رمزي مرخّص للاستخدام" }));
  }
  embeds.push(new EmbedBuilder()
    .setColor(0x398bff)
    .setTitle("بنر Discord عشوائي")
    .setImage(randomBannerUrl()));
  return embeds;
}

async function publishRandomProfile(guild) {
  const settings = settingsFor(guild.id);
  if (!settings.profileDropEnabled || !settings.profileDropChannel) return;

  const now = Date.now();
  if (now - (lastProfileDrop.get(guild.id) || 0) < 55_000) return;
  lastProfileDrop.set(guild.id, now);

  const channel = guild.channels.cache.get(settings.profileDropChannel);
  if (!channel?.isTextBased()) {
    console.warn(`Profile drop channel is unavailable in guild ${guild.id}`);
    return;
  }
  try {
    await channel.send({ embeds: makeProfileEmbeds(settings.profileDropType) });
  } catch (error) {
    console.error(`Profile drop failed in guild ${guild.id}:`, error.message);
  }
}

function startProfileDropScheduler() {
  clearInterval(profileDropTimer);
  profileDropTimer = setInterval(() => {
    for (const guild of client.guilds.cache.values()) {
      publishRandomProfile(guild).catch(error => {
        console.error(`Profile drop scheduler failed in guild ${guild.id}:`, error.message);
      });
    }
  }, 60_000);
  profileDropTimer.unref?.();
}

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

async function syncApplicationCommands(guildId) {
  if (!client.isReady() || !client.user) return;
  try {
    const settings = settingsFor(guildId);
    const builtIns = [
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
      new SlashCommandBuilder().setName("ticket-panel").setDescription("إرسال لوحة التذاكر"),
      new SlashCommandBuilder().setName("warn").setDescription("إنذار عضو").addUserOption(option =>
        option.setName("member").setDescription("العضو").setRequired(true)).addStringOption(option =>
        option.setName("reason").setDescription("السبب")),
      new SlashCommandBuilder().setName("lock").setDescription("قفل الروم الحالي"),
      new SlashCommandBuilder().setName("unlock").setDescription("فتح الروم الحالي"),
      new SlashCommandBuilder().setName("slowmode").setDescription("تحديد وضع بطئ للروم").addIntegerOption(option =>
        option.setName("seconds").setDescription("الثواني").setMinValue(0).setMaxValue(21600).setRequired(true)),
      new SlashCommandBuilder().setName("userinfo").setDescription("عرض معلومات عضو").addUserOption(option =>
        option.setName("member").setDescription("العضو").setRequired(true)),
      new SlashCommandBuilder().setName("serverinfo").setDescription("عرض معلومات السيرفر")
    ];
    const custom = (Array.isArray(settings.customCommands) ? settings.customCommands : [])
      .filter(command => command.enabled)
      .slice(0, 25)
      .map(command => new SlashCommandBuilder()
        .setName(command.name)
        .setDescription(safeText(command.description || "أمر مخصص", 100)));
    const rest = new REST({ version: "10" }).setToken(process.env.DISCORD_TOKEN);
    const guild = client.guilds.cache.get(guildId);
    if (guild) {
      await rest.put(Routes.applicationGuildCommands(client.user.id, guildId), {
        body: [...builtIns, ...custom].map(command =>
          command.setDefaultMemberPermissions(PermissionFlagsBits.Administrator).toJSON()
        )
      });
    }
  } catch (error) {
    console.error("Guild command sync failed:", error.message);
  }
}

client.once("ready", async () => {
  console.log(`SKR ready as ${client.user.tag}`);
  try {
    for (const guild of client.guilds.cache.values()) {
      await syncApplicationCommands(guild.id);
    }
    console.log("Slash commands registered");
  } catch (error) {
    console.error("Ready-time command sync failed:", error.message);
  }
  startProfileDropScheduler();
});

client.on("guildCreate", async guild => {
  await syncApplicationCommands(guild.id).catch(error =>
    console.error("New-guild command sync failed:", error.message)
  );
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

  if (Array.isArray(s.customCommands)) {
    const custom = s.customCommands.find(command => {
      if (!command.enabled) return false;
      const aliases = String(command.aliases || "")
        .split(",")
        .map(alias => alias.trim().toLowerCase())
        .filter(Boolean);
      return aliases.some(alias => content.toLowerCase() === alias || content.toLowerCase().startsWith(`${alias} `));
    });
    if (custom) {
      const response = safeText(custom.response, 2000);
      if (custom.embed) {
        await message.channel.send({
          embeds: [new EmbedBuilder().setColor(0x398bff).setTitle(safeText(custom.title, 256)).setDescription(response)]
        }).catch(() => {});
      } else if (response) {
        await message.reply(response).catch(() => {});
      }
      return;
    }
  }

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
    const s = settingsFor(interaction.guildId);
    const customCommand = (Array.isArray(s.customCommands) ? s.customCommands : [])
      .find(command => command.enabled && command.name === commandName);
    if (customCommand) {
      const response = safeText(customCommand.response, 2000);
      if (customCommand.embed) {
        await interaction.reply({
          embeds: [new EmbedBuilder().setColor(0x398bff).setTitle(safeText(customCommand.title, 256)).setDescription(response)]
        });
      } else {
        await interaction.reply({ content: response || "تم تنفيذ الأمر.", ephemeral: Boolean(customCommand.ephemeral) });
      }
    } else if (commandName === "ban" || commandName === "kick") {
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
    } else if (commandName === "warn") {
      const user = interaction.options.getUser("member");
      const reason = interaction.options.getString("reason") || "بدون سبب";
      await interaction.reply({ content: `تم إصدار إنذار لـ ${user.tag}: ${safeText(reason, 500)}` });
    } else if (commandName === "lock" || commandName === "unlock") {
      try {
        await interaction.channel.permissionOverwrites.edit(interaction.guild.id, {
          SendMessages: commandName === "unlock"
        });
        await interaction.reply({ content: commandName === "lock" ? "تم قفل الروم." : "تم فتح الروم." });
      } catch {
        await interaction.reply({ content: "تعذر تغيير صلاحيات الروم.", ephemeral: true });
      }
    } else if (commandName === "slowmode") {
      const seconds = interaction.options.getInteger("seconds");
      try {
        await interaction.channel.setRateLimitPerUser(seconds);
        await interaction.reply({ content: seconds ? `تم ضبط الوضع البطيء: ${seconds} ثانية.` : "تم إيقاف الوضع البطيء." });
      } catch {
        await interaction.reply({ content: "تعذر تغيير الوضع البطيء.", ephemeral: true });
      }
    } else if (commandName === "userinfo") {
      const user = interaction.options.getUser("member");
      const member = await interaction.guild.members.fetch(user.id).catch(() => null);
      await interaction.reply({
        embeds: [new EmbedBuilder()
          .setTitle(user.tag)
          .setThumbnail(user.displayAvatarURL({ size: 256 }))
          .addFields(
            { name: "معرّف المستخدم", value: user.id, inline: true },
            { name: "انضمام السيرفر", value: member?.joinedAt?.toLocaleString("ar") || "غير متاح", inline: true }
          )
          .setColor(0x398bff)]
      });
    } else if (commandName === "serverinfo") {
      await interaction.reply({
        embeds: [new EmbedBuilder()
          .setTitle(interaction.guild.name)
          .setThumbnail(interaction.guild.iconURL({ size: 256 }))
          .addFields(
            { name: "المعرف", value: interaction.guild.id, inline: true },
            { name: "الأعضاء", value: String(interaction.guild.memberCount), inline: true },
            { name: "الرومات", value: String(interaction.guild.channels.cache.size), inline: true }
          )
          .setColor(0x398bff)]
      });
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
    const modal = new ModalBuilder()
      .setCustomId(`skr_ticket_modal:${typeId}`)
      .setTitle(safeText(ticketType.name, 45));
    modal.addComponents(
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId("ticket_reason")
          .setLabel("سبب فتح التذكرة")
          .setStyle(TextInputStyle.Paragraph)
          .setRequired(true)
          .setMaxLength(500)
          .setPlaceholder("اكتب سبب فتح التذكرة...")
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId("ticket_details")
          .setLabel("تفاصيل إضافية")
          .setStyle(TextInputStyle.Paragraph)
          .setRequired(false)
          .setMaxLength(1000)
          .setPlaceholder("معلومات تساعد فريق الدعم...")
      )
    );
    await interaction.showModal(modal);
  }

  if (interaction.isModalSubmit() && interaction.customId.startsWith("skr_ticket_modal:")) {
    const s = settingsFor(interaction.guildId);
    const typeId = interaction.customId.slice("skr_ticket_modal:".length);
    const ticketType = s.ticketTypes.find(type => type.id === typeId);
    if (!ticketType) return interaction.reply({ content: "نوع التذكرة غير موجود.", ephemeral: true });
    const existing = interaction.guild.channels.cache.find(channel =>
      channel.topic?.startsWith("skr-ticket-owner:") &&
      channel.topic.includes(interaction.user.id)
    );
    if (existing) return interaction.reply({ content: `لديك تذكرة مفتوحة: ${existing}`, ephemeral: true });
    const reason = interaction.fields.getTextInputValue("ticket_reason");
    const details = interaction.fields.getTextInputValue("ticket_details") || "لا توجد تفاصيل إضافية";
    const counter = (ticketCounters.get(interaction.guildId) || 1598) + 1;
    ticketCounters.set(interaction.guildId, counter);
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
        name: `ticket-${counter}`,
        type: ChannelType.GuildText,
        parent: ticketType.category || s.ticketCategory || null,
        topic: `skr-ticket:${ticketType.id}|skr-ticket-owner:${interaction.user.id}`,
        permissionOverwrites: overwrites
      });
      const row1 = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId("skr_claim_ticket").setLabel("استلام").setEmoji("📥").setStyle(ButtonStyle.Success),
        new ButtonBuilder().setCustomId("skr_close_ticket").setLabel("إغلاق").setEmoji("🔒").setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId("skr_delete_ticket").setLabel("حذف").setEmoji("🗑").setStyle(ButtonStyle.Danger)
      );
      const row2 = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId("skr_add_person").setLabel("إضافة شخص").setEmoji("👤").setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId("skr_remind_ticket").setLabel("تذكير").setEmoji("🔔").setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId("skr_save_ticket").setLabel("حفظ المذكرة").setEmoji("📄").setStyle(ButtonStyle.Primary)
      );
      const ticketEmbed = new EmbedBuilder()
        .setColor(0x398bff)
        .setTitle(`Welcome to #${channel.name}`)
        .setDescription(`This is the start of the <#${channel.id}> private channel.`)
        .addFields(
          { name: "معلومات التذكرة", value: [
            `سبب فتح التذكرة: ${safeText(reason, 500)}`,
            `تفاصيل إضافية: ${safeText(details, 1000)}`,
            `رقم التذكرة: ${counter}`
          ].join("\n"), inline: false },
          { name: "صاحب التذكرة", value: `${interaction.user}`, inline: true }
        )
        .setThumbnail(interaction.user.displayAvatarURL({ size: 128 }))
        .setFooter({ text: `${ticketType.name} • ${interaction.guild.name}` })
        .setTimestamp();
      await channel.send({ content: `${interaction.user}`, embeds: [ticketEmbed], components: [row1, row2] });
      await interaction.reply({ content: `تم فتح تذكرتك: ${channel}`, ephemeral: true });
    } catch {
      await interaction.reply({ content: "تعذر فتح التذكرة.", ephemeral: true });
    }
  }

  if (interaction.isButton() && interaction.customId === "skr_close_ticket") {
    if (!interaction.channel?.name?.startsWith("ticket-")) {
      return interaction.reply({ content: "هذا ليس روم تذكرة.", ephemeral: true });
    }
    const s = settingsFor(interaction.guildId);
    const topic = interaction.channel.topic || "";
    const ticketTypeId = topic.match(/skr-ticket:([^|]+)/)?.[1] || "";
    const ownerId = topic.match(/skr-ticket-owner:([0-9]+)/)?.[1] || "";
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

  if (interaction.isButton() && interaction.customId === "skr_claim_ticket") {
    const allowed = interaction.memberPermissions?.has(PermissionFlagsBits.Administrator) ||
      interaction.member?.roles?.cache?.some(role =>
        role.id === settingsFor(interaction.guildId).ticketSupportRole
      );
    if (!allowed) return interaction.reply({ content: "استلام التذكرة مخصص لفريق الدعم أو الإدارة.", ephemeral: true });
    await interaction.reply({ content: `تم استلام التذكرة بواسطة ${interaction.user}.`, allowedMentions: { parse: [] } });
  }

  if (interaction.isButton() && interaction.customId === "skr_delete_ticket") {
    const allowed = interaction.memberPermissions?.has(PermissionFlagsBits.Administrator);
    if (!allowed) return interaction.reply({ content: "حذف التذكرة مخصص للإدارة فقط.", ephemeral: true });
    await interaction.reply({ content: "سيتم حذف التذكرة نهائيًا خلال 3 ثوانٍ." });
    setTimeout(() => interaction.channel.delete().catch(() => {}), 3000);
  }

  if (interaction.isButton() && interaction.customId === "skr_remind_ticket") {
    await interaction.reply({
      content: "🔔 تذكير: يرجى الرد على صاحب التذكرة وتوضيح حالة الطلب.",
      allowedMentions: { parse: [] }
    });
  }

  if (interaction.isButton() && interaction.customId === "skr_add_person") {
    const allowed = interaction.memberPermissions?.has(PermissionFlagsBits.Administrator);
    if (!allowed) return interaction.reply({ content: "إضافة الأشخاص مخصصة للإدارة وفريق الدعم.", ephemeral: true });
    const modal = new ModalBuilder()
      .setCustomId("skr_add_person_modal")
      .setTitle("إضافة شخص للتذكرة");
    modal.addComponents(
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId("person_id")
          .setLabel("معرّف العضو")
          .setStyle(TextInputStyle.Short)
          .setRequired(true)
          .setMaxLength(25)
          .setPlaceholder("1430...")
      )
    );
    await interaction.showModal(modal);
  }

  if (interaction.isModalSubmit() && interaction.customId === "skr_add_person_modal") {
    const personId = interaction.fields.getTextInputValue("person_id").trim();
    if (!/^\d{15,25}$/.test(personId)) {
      return interaction.reply({ content: "معرّف العضو غير صالح.", ephemeral: true });
    }
    try {
      await interaction.channel.permissionOverwrites.edit(personId, {
        ViewChannel: true,
        SendMessages: true,
        ReadMessageHistory: true
      });
      await interaction.reply({ content: `تمت إضافة العضو <@${personId}> إلى التذكرة.` });
    } catch {
      await interaction.reply({ content: "تعذر إضافة العضو.", ephemeral: true });
    }
  }

  if (interaction.isButton() && interaction.customId === "skr_save_ticket") {
    try {
      const messages = await interaction.channel.messages.fetch({ limit: 100 });
      const lines = [...messages.values()].reverse().map(message =>
        `[${message.createdAt.toISOString()}] ${message.author.tag}: ${message.cleanContent || "(مرفق أو Embed)"}`
      );
      const attachment = new AttachmentBuilder(
        Buffer.from(lines.join("\n"), "utf8"),
        { name: `${interaction.channel.name}-transcript.txt` }
      );
      await interaction.reply({
        content: "تم حفظ نص المذكرة.",
        files: [attachment],
        ephemeral: true
      });
    } catch {
      await interaction.reply({ content: "تعذر حفظ المذكرة.", ephemeral: true });
    }
  }
});

app.get("/api/status", (req, res) => res.json({
  publicAccess: true,
  botReady: client.isReady(),
  botName: client.user?.tag || null,
  botId: client.user?.id || null,
  botAvatar: client.user?.displayAvatarURL({ size: 128 }) || null,
  avatarPasswordSet: Boolean(db.avatarPasswordHash)
}));

app.post("/api/bot/avatar/password", express.json({ limit: "10kb" }), async (req, res) => {
  const currentPassword = safeText(req.body.currentPassword, 200);
  const newPassword = safeText(req.body.newPassword, 200);
  if (newPassword.length < 8) {
    return res.status(400).json({ error: "كلمة المرور يجب أن تكون 8 أحرف على الأقل." });
  }
  if (!db.avatarPasswordHash) {
    if (process.env.OWNER_PASSWORD) {
      db.avatarPasswordHash = await bcrypt.hash(process.env.OWNER_PASSWORD, 10);
    } else {
      db.avatarPasswordHash = await bcrypt.hash(newPassword, 10);
      save();
      return res.json({ ok: true, changed: true });
    }
  }
  if (!await bcrypt.compare(currentPassword, db.avatarPasswordHash)) {
    return res.status(401).json({ error: "كلمة المرور الحالية غير صحيحة." });
  }
  db.avatarPasswordHash = await bcrypt.hash(newPassword, 10);
  save();
  res.json({ ok: true, changed: true });
});

app.post("/api/bot/avatar", express.json({ limit: "6mb" }), async (req, res) => {
  if (!db.avatarPasswordHash) {
    return res.status(403).json({ error: "عيّن كلمة مرور خاصة بتغيير صورة البوت أولاً." });
  }
  const password = safeText(req.body.password, 200);
  if (!await bcrypt.compare(password, db.avatarPasswordHash)) {
    return res.status(401).json({ error: "كلمة المرور غير صحيحة." });
  }
  const match = typeof req.body.data === "string"
    ? req.body.data.match(/^data:image\/(?:png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/)
    : null;
  if (!match) return res.status(400).json({ error: "ارفع صورة PNG أو JPG أو WEBP فقط." });
  const buffer = Buffer.from(match[1], "base64");
  if (!buffer.length || buffer.length > 4 * 1024 * 1024) {
    return res.status(413).json({ error: "حجم الصورة يجب ألا يتجاوز 4 ميجابايت." });
  }
  if (!client.isReady()) return res.status(503).json({ error: "البوت غير متصل بـ Discord الآن." });
  try {
    await client.user.setAvatar(buffer);
    res.json({ ok: true, botAvatar: client.user.displayAvatarURL({ size: 128 }) });
  } catch (error) {
    console.error("Avatar update failed:", error.message);
    res.status(400).json({ error: "تعذر تغيير صورة البوت. تحقق من الصيغة وحاول لاحقًا." });
  }
});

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
  const imageFields = ["welcomeImage", "leaveImage", "ticketPanelImage", "autoLineImage"];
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
  if (!["men", "women", "couples", "mixed"].includes(current.profileDropType)) {
    current.profileDropType = "mixed";
  }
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
  if (Array.isArray(current.customCommands)) {
    const names = new Set();
    const commands = current.customCommands.slice(0, 25);
    for (const command of commands) {
      if (!command || typeof command !== "object" || Array.isArray(command)) {
        return res.status(400).json({ error: "أحد الأوامر المخصصة غير صالح." });
      }
      const name = String(command.name || "").trim().toLowerCase();
      if (!/^[a-z][a-z0-9-]{0,31}$/.test(name)) {
        return res.status(400).json({ error: "اسم الأمر يجب أن يبدأ بحرف ويحتوي على أحرف إنجليزية وأرقام أو شرطة فقط." });
      }
      if (names.has(name)) return res.status(400).json({ error: "لا يمكن تكرار اسم أمر مخصص." });
      names.add(name);
      command.name = name;
      command.description = safeText(command.description, 100);
      command.aliases = safeText(command.aliases, 200);
      command.title = safeText(command.title, 256);
      command.response = safeText(command.response, 2000);
      command.enabled = Boolean(command.enabled);
      command.embed = Boolean(command.embed);
      command.ephemeral = Boolean(command.ephemeral);
    }
    current.customCommands = commands;
  }
  save();
  syncApplicationCommands(guildId).catch(() => {});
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


app.get("*", (req, res) => res.sendFile(path.join(__dirname, "public", "index.html")));

app.listen(PORT, () => console.log(`SKR dashboard listening on ${PORT}`));

if (!process.env.DISCORD_TOKEN) {
  console.warn("Missing DISCORD_TOKEN environment variable");
} else {
  client.login(process.env.DISCORD_TOKEN).catch(error =>
    console.error("Discord login failed:", error.message)
  );
}
