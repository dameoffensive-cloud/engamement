import { Client, GatewayIntentBits, EmbedBuilder, Events } from 'discord.js';
import { config } from '../config.js';
import { DEFAULT_DISCORD_TEMPLATE, renderTemplate } from '../messageTemplates.js';

const APPROVE_EMOJI = '✅';
const REJECT_EMOJI = '❌';

/**
 * Single shared Discord bot for the whole SaaS — one login, posts into
 * whichever channel each tenant configured on their dashboard. This is
 * simpler and cheaper than running a bot instance per streamer, and it's
 * how most "add our bot to your server" products work.
 */
export class DiscordBot {
  constructor() {
    this.client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessageReactions] });
    this.ready = new Promise((resolve) => {
      this.client.once(Events.ClientReady, () => {
        console.log(`[discordBot] logged in as ${this.client.user.tag}`);
        resolve();
      });
    });
  }

  async login() {
    if (!config.discord.botToken) {
      console.warn('[discordBot] DISCORD_BOT_TOKEN not set — Discord posting disabled');
      return;
    }
    await this.client.login(config.discord.botToken);
    await this.ready;
  }

  buildEmbed(clip, { pendingApproval = false, messageTemplate } = {}) {
    const description = pendingApproval
      ? `A chat spike was detected — react ${APPROVE_EMOJI} to post this clip, or ${REJECT_EMOJI} to discard it.`
      : renderTemplate(messageTemplate || DEFAULT_DISCORD_TEMPLATE, { clipUrl: clip.url });

    const embed = new EmbedBuilder()
      .setTitle(clip.title || 'New clip! 🔥')
      .setURL(clip.url)
      .setColor(pendingApproval ? 0xf1c40f : 0x9146ff)
      .setDescription(description);

    if (clip.thumbnailUrl) embed.setImage(clip.thumbnailUrl);

    // Same fix as the self-hosted bot: never call .setFooter() with empty
    // text, Discord's API rejects it.
    const footerText = pendingApproval ? 'Awaiting mod approval' : '';
    if (footerText) embed.setFooter({ text: footerText });

    return embed;
  }

  async postClip(channelId, clip, { autoPost = true, messageTemplate } = {}) {
    if (!this.client.isReady()) {
      console.warn('[discordBot] client not ready, dropping clip post');
      return;
    }

    const channel = await this.client.channels.fetch(channelId).catch(() => null);
    if (!channel?.isTextBased()) {
      console.warn(`[discordBot] channel ${channelId} not found or not text-based`);
      return;
    }

    if (autoPost) {
      await channel.send({ embeds: [this.buildEmbed(clip, { pendingApproval: false, messageTemplate })] });
      return;
    }

    const message = await channel.send({ embeds: [this.buildEmbed(clip, { pendingApproval: true })] });
    await message.react(APPROVE_EMOJI);
    await message.react(REJECT_EMOJI);
  }

  /**
   * Posts to multiple channels (a streamer's own configured channels, plus
   * optionally the GrowLive Discovery channel). Each channel is attempted
   * independently — one bad/removed channel ID shouldn't stop the others
   * from getting the clip.
   */
  async postClipToChannels(channelIds, clip, options = {}) {
    const uniqueIds = [...new Set(channelIds.filter(Boolean))];
    await Promise.all(
      uniqueIds.map((channelId) =>
        this.postClip(channelId, clip, options).catch((err) =>
          console.warn(`[discordBot] failed posting to channel ${channelId}:`, err.message)
        )
      )
    );
  }
}
