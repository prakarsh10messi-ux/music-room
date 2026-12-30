import { YOUTUBE, youTubeId, type Track } from '../shared/types.ts';
import type { MusicProvider } from './providers.ts';
import { RoomError } from './room.ts';

/**
 * YouTube, through YouTube's own embedded player only.
 *
 * Every phone streams the video itself in a visible player, ads and all. This server handles
 * titles and links and never touches the audio, which is why `audio()` always returns null.
 */
export class YouTubeProvider implements MusicProvider {
  readonly id = YOUTUBE;
  private known = new Map<string, Track>();
  constructor(private apiKey: string) {}
  async catalogue() { return []; }
  async audio() { return null; }

  /** A pasted link, or a search when an API key is configured. */
  async find(query: string): Promise<Track[]> {
    const id = videoId(query);
    if (id) return [await this.lookup(`yt-${id}`) as Track];
    if (/^https?:/.test(query)) throw new RoomError('That isn’t a link to a YouTube video.');
    if (!this.apiKey) throw new RoomError('Paste a YouTube link. Search isn’t set up on this server.');
    const url = new URL('https://www.googleapis.com/youtube/v3/search');
    url.search = String(new URLSearchParams({
      part: 'snippet', type: 'video', videoEmbeddable: 'true', videoCategoryId: '10', maxResults: '12', q: query,
    }));
    const r = await get(url, { 'X-Goog-Api-Key': this.apiKey });
    if (!r.ok) throw new RoomError(r.status === 403 ? 'YouTube search has hit today’s limit. Paste a link instead.' : 'YouTube search isn’t answering. Try again.');
    const { items = [] } = await r.json() as any;
    return items.map((i: any) => this.remember(i.id.videoId, unescape(i.snippet.title), unescape(i.snippet.channelTitle)));
  }

  async lookup(trackId: string): Promise<Track | null> {
    const id = youTubeId(trackId);
    if (!id || !/^[\w-]{11}$/.test(id)) return null;
    const known = this.known.get(trackId);
    if (known) return known;
    const r = await get(new URL(`https://www.youtube.com/oembed?format=json&url=https://www.youtube.com/watch?v=${id}`));
    if (r.status === 401 || r.status === 403) throw new RoomError('The owner doesn’t allow that video to play outside YouTube. Try another version.');
    if (!r.ok) throw new RoomError('YouTube couldn’t find that video.');
    const v = await r.json() as any;
    return this.remember(id, v.title, v.author_name);
  }

  private remember(id: string, title: string, channel: string): Track {
    const t: Track = {
      id: `yt-${id}`, provider: this.id, title: String(title).slice(0, 120), artist: String(channel).slice(0, 120), durationSec: 0,
      artUrl: `https://i.ytimg.com/vi/${id}/hqdefault.jpg`, license: 'Plays in YouTube’s player', peaks: null,
    };
    if (this.known.size > 2000) this.known.clear();
    this.known.set(t.id, t);
    return t;
  }
}

const get = (url: URL, headers?: Record<string, string>) =>
  fetch(url, { headers, signal: AbortSignal.timeout(8000) }).catch(() => { throw new RoomError('YouTube isn’t answering. Try again.'); });

const unescape = (s: string) => s.replace(/&(amp|quot|#39|lt|gt);/g, (_, e) => ({ amp: '&', quot: '"', '#39': '’', lt: '<', gt: '>' }[e as 'amp']!));

export function videoId(input: string): string | null {
  let u: URL;
  try { u = new URL(/^(www\.|m\.|music\.)?youtu/.test(input) ? `https://${input}` : input); } catch { return null; }
  const host = u.hostname.replace(/^(www|m|music)\./, '');
  const id = host === 'youtu.be' ? u.pathname.slice(1)
    : host === 'youtube.com' ? u.searchParams.get('v') ?? /^\/(?:shorts|embed|live)\/([\w-]+)/.exec(u.pathname)?.[1] : null;
  return id && /^[\w-]{11}$/.test(id) ? id : null;
}
