/// <reference path="./online-streaming-provider.d.ts" />

/**
 * AnimeUnity (IT) per Seanime. Le chiamate possono usare VM diverse.
 * Lingua e serie viaggiano nell'ID, mai in una preferenza globale.
 */
type Lang = "ita" | "jpn";
type Variant = { language?: string; episodes_count?: number };
type Anime = {
    id: number | string; slug: string; title?: string; title_it?: string;
    title_eng?: string; title_ja?: string; anilist_id?: number; mal_id?: number;
    year?: number; total_episodes?: number; type?: string; variants?: Variant[];
};
type AUVideo = { id: string | number; language?: string };
type AUEpisode = {
    id?: number | string; number?: number | string; seq_number_start?: number;
    is_filler?: boolean; videos?: AUVideo[];
};
type Tab = { episodes: AUEpisode[]; tab_size?: number; total?: number; start?: number };
type Props = {
    anime?: Anime; animes?: { data?: Anime[] }; video?: AUVideo;
    episode?: AUEpisode; loadedEpisodes?: Tab; embedUrl?: string;
};
type Player = { embed: string; first: string; second: string; mp4: string };
type HeadersAU = Record<string, string>;

class Provider {
    private readonly base = "https://animeunity.cv";
    private readonly agent = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

    getSettings(): Settings {
        return { episodeServers: ["vixcloud", "vixcloud 2", "mp4"], supportsDub: true };
    }

    private headers(referer: string, json = false): HeadersAU {
        return { "User-Agent": this.agent, Referer: referer,
            Accept: json ? "application/json, text/plain, */*" : "text/html,application/xhtml+xml,*/*" };
    }

    private async read(url: string, headers: HeadersAU, label: string): Promise<string> {
        try {
            const response = await fetch(url, {
                headers, timeout: 15,
                // VixCloud rejects the default impersonating transport. Use plain HTTPS.
                noCloudflareBypass: label === "Lettore VixCloud"
            });
            if (response.status === 403 && label === "Lettore VixCloud") throw "Accesso al lettore esterno rifiutato (HTTP 403). YORU_PLAYER_HTTP_403";
            if (!response.ok) throw label + " (HTTP " + response.status + ").";
            return await response.text();
        } catch (e) {
            // Le stringhe conservano il messaggio nel passaggio Goja -> Go.
            throw typeof e === "string" ? e : label + " non raggiungibile. Riprova tra poco.";
        }
    }

    private json(text: string): any {
        try { return JSON.parse(text); } catch (_) { return null; }
    }

    private unescapeHtml(value: string): string {
        return value.replace(/&quot;|&#0*34;/g, '"').replace(/&#0*39;|&apos;|&#x27;/gi, "'")
            .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
    }

    private page(text: string): Props | null {
        if (/^\s*\{/.test(text)) return this.json(text)?.props || null;
        if (typeof LoadDoc === "function") {
            try {
                const data = LoadDoc(text)("#app").attr("data-page");
                const parsed = data && this.json(data);
                if (parsed?.props) return parsed.props;
            } catch (_) { /* Compatibilità con altri runtime. */ }
        }
        const data = text.match(/\bdata-page\s*=\s*(["'])([\s\S]*?)\1/i);
        return data ? this.json(this.unescapeHtml(data[2]))?.props || null : null;
    }

    // Due sole voci temporanee, una per la ricerca e una per il player.
    // Nessun URL temporaneo è scritto sul disco dal provider.
    private recall<T>(slot: string, key: string, ttl: number): T | null {
        if (typeof $store === "undefined") return null;
        try {
            const value = this.json($store.get<string>("au12." + slot) || "");
            const age = Date.now() - value?.time;
            return value?.key === key && age >= 0 && age < ttl ? value.data : null;
        } catch (_) { return null; }
    }

    private remember(slot: string, key: string, data: unknown): void {
        if (typeof $store === "undefined") return;
        try { $store.set("au12." + slot, JSON.stringify({ key, time: Date.now(), data })); }
        catch (_) { /* Cache facoltativa. */ }
    }

    private lang(input?: string): Lang | "" {
        const s = String(input || "").trim().toLowerCase();
        if (["it", "ita", "italian"].includes(s)) return "ita";
        if (["ja", "jpn", "japanese"].includes(s)) return "jpn";
        return "";
    }

    private key(anime: Anime): string {
        if (!anime || !/^\d+$/.test(String(anime.id)) || !anime.slug ||
            /[/?#\\:\s]/.test(anime.slug)) return "";
        return anime.id + "-" + anime.slug;
    }

    private result(a: Anime, lang: Lang, manual: boolean): SearchResult {
        const key = this.key(a);
        const title = this.unescapeHtml(a.title || a.title_eng || a.title_it || a.slug);
        const label = lang === "ita" ? "ITA" : "SUB";
        const year = a.year && !title.includes(String(a.year)) ? " · " + a.year : "";
        const extra = manual ? " [" + label + year + "]" : "";
        return { id: key + "::" + lang, title: title + extra, url: this.base + "/anime/" + key,
            subOrDub: lang === "ita" ? "dub" : "sub" };
    }

    private terms(opts: SearchOptions): string[] {
        const media = opts.media;
        const names = [media?.englishTitle, media?.romajiTitle, opts.query, ...(media?.synonyms || [])]
            .filter((s): s is string => !!s && !!s.trim());
        const result: string[] = [];
        const add = (s: string) => {
            const q = s.replace(/×/g, " x ").replace(/\s+/g, " ").trim().toLowerCase();
            if (q && !result.includes(q)) result.push(q);
        };
        // L'archivio può chiamare "Titolo 2" ciò che AniList chiama "Titolo Season 2".
        for (const name of names.slice(0, 2)) {
            add(name.replace(/\b(?:season|stagione)\s*(\d+)\b/gi, "$1")
                .replace(/\b(\d+)(?:st|nd|rd|th)\s+season\b/gi, "$1")
                .replace(/\s+\((?:19|20)\d{2}\)\s*$/, ""));
        }
        if (typeof $scannerUtils !== "undefined") {
            try {
                const smart = $scannerUtils.buildSmartSearchTitles(names);
                for (const s of (smart.titles || []).slice(0, 3)) add($scannerUtils.sanitizeQuery(s));
            } catch (_) { /* Mantieni le query originali. */ }
        }
        names.forEach(add);
        return result.slice(0, 6);
    }

    private async catalog(q: string, archive: boolean): Promise<Anime[]> {
        const path = archive ? "/archive?query=" : "/api/search?q=";
        const body = await this.read(this.base + path + encodeURIComponent(q),
            this.headers(this.base + "/archive", !archive), "Ricerca AnimeUnity");
        const data = archive ? this.page(body)?.animes?.data : this.json(body);
        const rows = Array.isArray(data) ? data : data?.data || data?.results || data?.animes;
        if (!Array.isArray(rows)) throw "Risposta di ricerca AnimeUnity non riconosciuta.";
        return rows.filter(a => this.key(a));
    }

    private norm(s: string): string {
        return this.unescapeHtml(s).toLowerCase().replace(/×/g, " x ")
            .replace(/\((?:19|20)\d{2}\)/g, " ")
            .replace(/\b(?:season|stagione)\s*(\d+)\b/g, "$1")
            .replace(/\b(\d+)(?:st|nd|rd|th)\s+season\b/g, "$1")
            .replace(/[\s_:.!?'/()[\]–—-]+/g, " ").trim();
    }

    // Restituisce una sola identità certa. La lingua si verifica DOPO la scelta
    // della serie, altrimenti una versione doppiata può sostituire un'altra stagione.
    private fallback(rows: Anime[], opts: SearchOptions): Anime | null {
        const m = opts.media;
        const year = Number(m.startDate?.year || opts.year || 0);
        const count = Number(m.episodeCount || 0);
        const names = [m.englishTitle, m.romajiTitle, opts.query, ...(m.synonyms || [])]
            .map(x => this.norm(x || "")).filter(Boolean);
        const matches: { item: Anime; score: number }[] = [];
        for (const item of rows) {
            if (Number(item.anilist_id) > 0) continue; // un ID AniList diverso è vincolante
            if (Number(m.idMal) > 0 && Number(item.mal_id) > 0) {
                if (Number(m.idMal) === Number(item.mal_id)) matches.push({ item, score: 100 });
                continue;
            }
            const aliases = [item.title, item.title_eng, item.title_it, item.title_ja, item.slug];
            if (!aliases.some(s => s && names.includes(this.norm(s)))) continue;
            if (year && item.year && Number(item.year) !== year) continue;
            const comparable = count > 0 && Number(item.total_episodes) > 0 && m.status !== "RELEASING";
            if (comparable && count !== Number(item.total_episodes)) continue;
            const type = (m.format || "").toLowerCase().replace("tv_short", "tv");
            if (type && item.type && type !== item.type.toLowerCase()) continue;
            const score = (year && item.year ? 4 : 0) + (comparable ? 2 : 0) + (type && item.type ? 1 : 0);
            matches.push({ item, score });
        }
        matches.sort((a, b) => b.score - a.score);
        if (!matches.length || matches[0].score === matches[1]?.score) return null;
        return matches[0].item;
    }

    async search(opts: SearchOptions): Promise<SearchResult[]> {
        const query = (opts.query || "").trim();
        if (!query) return [];
        const lang: Lang = opts.dub ? "ita" : "jpn";
        const aid = Number(opts.media?.id);
        const automatic = aid > 0;
        const memo = aid + ":" + lang;
        if (automatic) {
            const cached = this.recall<SearchResult[]>("search", memo, 15000);
            if (cached) return cached;
        }
        const found = new Map<string, Anime>();
        let failure = "";
        const queries = automatic ? this.terms(opts) : [query];
        for (const q of queries) {
            let rows: Anime[] = [];
            try {
                rows = await this.catalog(q, true);
            } catch (err) {
                failure = String(err);
                if (/HTTP (403|429|5\d\d)/.test(failure)) throw failure;
            }
            if (!rows.length) {
                try { rows = await this.catalog(q, false); }
                catch (err) {
                    failure = String(err);
                    if (/HTTP (403|429|5\d\d)/.test(failure)) throw failure;
                }
            }
            for (const a of rows) {
                const old = found.get(this.key(a));
                if (!old || (!old.anilist_id && a.anilist_id)) found.set(this.key(a), a);
                if (automatic && Number(a.anilist_id) === aid) {
                    const result = [this.result(a, lang, false)];
                    this.remember("search", memo, result);
                    return result;
                }
            }
        }
        const rows = Array.from(found.values());
        if (!rows.length && failure) throw failure;
        if (!automatic) {
            return rows.filter(a => !a.variants?.length || a.variants.some(v => this.lang(v.language) === lang))
                .map(a => this.result(a, lang, true));
        }
        const match = this.fallback(rows, opts);
        if (!match) return [];
        const result = [this.result(match, lang, false)];
        this.remember("search", memo, result);
        return result;
    }

    private async allEpisodes(first: Tab, id: string, referer: string): Promise<AUEpisode[]> {
        const size = Number(first.tab_size ?? first.episodes.length);
        const total = Number(first.total ?? first.episodes.length);
        const initial = Number(first.start || 1);
        const incomplete = "Elenco episodi incompleto. Riprova tra poco.";
        if (!Number.isSafeInteger(total) || total < 0 || total > 10000) throw incomplete;
        if (total <= first.episodes.length) return first.episodes;
        if (!Number.isSafeInteger(size) || size <= 0 || Math.ceil(total / size) > 100) throw incomplete;
        const out: AUEpisode[] = [];
        const seen = new Set<string>();
        // Una scheda può aprirsi sull'ultima pagina. Recupera tutte le altre una volta sola.
        for (let start = 1; start <= total; start += size) {
            let tab = first;
            if (start !== initial) {
                const url = this.base + "/api/anime/" + id + "/episodes?start=" + start;
                tab = this.json(await this.read(url, this.headers(referer, true), "Pagina episodi " + start));
            }
            if (!Array.isArray(tab?.episodes) || !tab.episodes.length ||
                (tab.start != null && Number(tab.start) !== start)) throw incomplete;
            for (const episode of tab.episodes) {
                if (!episode) throw incomplete;
                const key = String(episode.id ?? episode.number ?? episode.seq_number_start);
                if (seen.has(key)) continue;
                seen.add(key);
                out.push(episode);
            }
        }
        // Seanime conserva a lungo gli elenchi riusciti. Non memorizzare un risultato parziale.
        if (out.length < total) throw incomplete;
        return out;
    }

    private numberOf(row: AUEpisode): number {
        const label = String(row.number ?? "").trim();
        if (/^\d+[.,]\d*[1-9]\d*$/.test(label)) return 0;
        const n = Number(row.seq_number_start ?? row.number);
        return Number.isSafeInteger(n) && n > 0 ? n : 0;
    }

    async findEpisodes(id: string): Promise<EpisodeDetails[]> {
        const parsed = /^((\d+)-[^:/?#\\\s]+)(?:::(ita|jpn))?$/.exec(id);
        if (!parsed) throw "Identificativo AnimeUnity non valido.";
        const [, key, animeId, language] = parsed;
        const lang = language || "jpn"; // compatibilità con i vecchi ID senza suffisso
        const url = this.base + "/anime/" + key;
        const props = this.page(await this.read(url, this.headers(this.base + "/"), "Pagina AnimeUnity"));
        if (props?.anime?.id != null && String(props.anime.id) !== animeId)
            throw "AnimeUnity ha aperto una serie diversa. Controlla l'abbinamento.";
        const tab = props?.loadedEpisodes;
        if (!tab || !Array.isArray(tab.episodes)) throw "Elenco episodi non disponibile.";
        const rows = await this.allEpisodes(tab, animeId, url);
        const videos = new Set<string>();
        const episodes = new Map<number, EpisodeDetails>();
        for (const row of rows) {
            const number = this.numberOf(row);
            if (!number || episodes.has(number) || !Array.isArray(row.videos)) continue;
            const video = row.videos.find(v => v && this.lang(v.language) === lang &&
                /^\d+$/.test(String(v.id)) && !videos.has(String(v.id)));
            if (!video) continue;
            const videoId = String(video.id);
            videos.add(videoId);
            const label = lang === "ita" ? "[ITA]" : "[SUB]";
            episodes.set(number, {
                id: videoId, number, url: url + "/" + videoId,
                title: "Episodio " + number + " " + label + (row.is_filler ? " [Filler]" : "")
            });
        }
        if (!episodes.size) {
            if (!rows.length) throw "Nessun episodio pubblicato per questa serie.";
            if (lang === "ita") throw "Doppiaggio italiano non disponibile per questa serie su AnimeUnity. Prova la versione SUB.";
            throw "Versione SUB non disponibile per questa serie su AnimeUnity. Prova la versione ITA.";
        }
        return Array.from(episodes.values()).sort((a, b) => a.number - b.number);
    }

    private decodeUrl(value: string): string {
        return value.replace(/\\u0026/gi, "&").replace(/\\u003d/gi, "=").replace(/\\u002f/gi, "/")
            .replace(/\\\//g, "/").replace(/&amp;/g, "&").replace(/\\(['"])/g, "$1").trim();
    }

    private playerUrl(value: string, kind: "embed" | "playlist" | "mp4"): string {
        if (!value) return "";
        try {
            const url = new URL(this.decodeUrl(value));
            if (url.protocol !== "https:" || url.username || url.password || url.port) return "";
            const host = url.hostname.toLowerCase();
            const isPlayer = /(^|\.)vixcloud\.[a-z]{2,12}$/.test(host);
            const isCdn = /(^|\.)vix-content\.net$/.test(host);
            if (kind === "embed") return isPlayer && /^\/embed\//.test(url.pathname) ? url.toString() : "";
            if (!isPlayer && !isCdn) return "";
            if (kind === "mp4" && !/\.mp4$/i.test(url.pathname)) return "";
            return url.toString();
        } catch (_) { return ""; }
    }

    // Legge l'oggetto letterale di VixCloud senza eseguire script della pagina.
    private objectAfter(source: string, marker: RegExp): string {
        const match = marker.exec(source);
        if (!match) return "";
        const start = source.indexOf("{", match.index + match[0].length);
        if (start < 0) return "";
        let depth = 0, quote = "", escaped = false;
        for (let i = start; i < source.length; i++) {
            const c = source[i];
            if (quote) {
                if (escaped) escaped = false;
                else if (c === "\\") escaped = true;
                else if (c === quote) quote = "";
            } else if (c === "'" || c === '"') quote = c;
            else if (c === "{") depth++;
            else if (c === "}" && --depth === 0) return source.slice(start, i + 1);
        }
        return "";
    }

    private parsePlayer(html: string, embed: string): Player {
        const player: Player = { embed, first: "", second: "", mp4: "" };
        const link = html.match(/(?:window\.downloadUrl\s*=|["']download_?url["']\s*:)\s*(["'\x60])([^"'\x60]+)\1/i);
        player.mp4 = this.playerUrl(link?.[2] || "", "mp4");
        const master = this.objectAfter(html, /window\.masterPlaylist\s*=/);
        const params = this.objectAfter(master, /["']?params["']?\s*:/);
        if (!params) return player;
        const fields = new Map<string, string>();
        const pairs = /['"]?([\w$]+)['"]?\s*:\s*(?:(["'])(.*?)\2|(\d+))/g;
        let match: RegExpExecArray | null;
        while ((match = pairs.exec(params)) !== null) {
            const value = match[3] || match[4];
            if (value) fields.set(match[1], this.decodeUrl(value));
        }
        if (!fields.get("token") || !fields.get("expires")) return player;
        const fullHD = /window\.canPlayFHD\s*=\s*true\b/.test(html) ||
            new URL(embed).searchParams.get("canPlayFHD") === "1";
        const prepare = (raw: string): string => {
            const valid = this.playerUrl(raw, "playlist");
            if (!valid) return "";
            const url = new URL(valid);
            for (const name of ["token", "expires", "asn", "h"]) url.searchParams.delete(name);
            fields.forEach((v, k) => url.searchParams.set(k, v));
            if (fullHD) url.searchParams.set("h", "1");
            return url.toString();
        };
        const list = html.match(/window\.streams\s*=\s*(\[[\s\S]*?\])\s*;/);
        const streams = list && this.json(list[1]);
        if (Array.isArray(streams)) {
            for (const stream of streams) {
                if (!stream || typeof stream.url !== "string") continue;
                const name = String(stream.name || "").toLowerCase();
                if (name === "server1") player.first = prepare(stream.url);
                if (name === "server2") player.second = prepare(stream.url);
            }
        }
        if (!player.first) {
            const fallback = master.match(/["']?url["']?\s*:\s*(["'])(.*?)\1/);
            player.first = prepare(fallback?.[2] || "");
        }
        if (player.first === player.second) player.second = "";
        return player;
    }

    private location(ep: EpisodeDetails): string {
        const url = ep.url || "";
        const full = url.startsWith("/") ? this.base + url : url;
        if (!full.startsWith(this.base + "/anime/") || !/^\d+$/.test(String(ep.id)) ||
            !/^\/anime\/\d+-[^:/?#\\\s]+\/\d+$/.test(full.slice(this.base.length)) ||
            !full.endsWith("/" + ep.id)) throw "Indirizzo dell'episodio non valido.";
        return full;
    }

    private async player(ep: EpisodeDetails, fresh: boolean): Promise<Player> {
        const url = this.location(ep);
        const expected = /\[ITA\]/i.test(ep.title || "") ? "ita" : /\[SUB\]/i.test(ep.title || "") ? "jpn" : "";
        const key = url + "|" + expected + "|" + ep.number;
        // Seanime interroga i server in sequenza. Riusa la stessa pagina solo per
        // le alternative, mentre il primo server e i refresh ripartono dalla fonte.
        if (!fresh) {
            if (this.recall<boolean>("denied", key, 10000)) throw "Accesso al lettore esterno rifiutato (HTTP 403). YORU_PLAYER_HTTP_403";
            const cached = this.recall<Player>("player", key, 10000);
            if (cached) return cached;
        }
        const headers = this.headers(this.base + "/");
        if (fresh) headers["Cache-Control"] = "no-cache";
        const props = this.page(await this.read(url, headers, "Episodio AnimeUnity"));
        const video = props?.video;
        if (!video || String(video.id) !== String(ep.id))
            throw "Video diverso da quello richiesto. Aggiorna gli episodi.";
        if (expected && this.lang(video.language) !== expected)
            throw "La lingua del video non corrisponde alla versione richiesta.";
        if (props?.anime?.id != null && !url.startsWith(this.base + "/anime/" + props.anime.id + "-"))
            throw "Serie diversa da quella richiesta.";
        const embed = this.playerUrl(props?.embedUrl || "", "embed");
        if (!embed) throw "Lettore VixCloud non disponibile.";
        let html: string;
        try {
            html = await this.read(embed, this.headers(url), "Lettore VixCloud");
        } catch (error) {
            if (typeof error === "string" && error.endsWith("YORU_PLAYER_HTTP_403"))
                this.remember("denied", key, true);
            throw error;
        }
        this.remember("denied", key, false);
        const player = this.parsePlayer(html, embed);
        this.remember("player", key, player);
        return player;
    }

    // Goja espone una mappa, il Playground esterno può usare le Headers del browser.
    private header(values: any, name: string): string {
        return values?.[name] || values?.[name.toLowerCase()] || values?.get?.(name) || "";
    }

    private async checkMp4(url: string, headers: HeadersAU): Promise<void> {
        const head = await fetch(url, { method: "HEAD", headers, timeout: 7, noCloudflareBypass: true });
        if (head.status === 405 || head.status === 501) return;
        if (!head.ok) throw "MP4 HTTP " + head.status;
        if (/text\/html/i.test(this.header(head.headers, "Content-Type"))) throw "Risposta MP4 non valida.";
        // Alcuni CDN danno 200 a HEAD e 503 a GET. Prova il file solo se il server
        // dichiara di supportare intervalli e senza seguire reindirizzamenti.
        if (this.header(head.headers, "Accept-Ranges").toLowerCase() !== "bytes") return;
        const sample = await fetch(url, {
            headers: { ...headers, Range: "bytes=0-31" }, redirect: "manual", timeout: 4, noCloudflareBypass: true
        });
        if (sample.status !== 206) throw "Intervallo MP4 non disponibile (HTTP " + sample.status + ").";
        const range = this.header(sample.headers, "Content-Range");
        if (!/^bytes 0-31\//i.test(range) || /text\/html/i.test(this.header(sample.headers, "Content-Type")))
            throw "Intervallo MP4 non valido.";
    }

    async findEpisodeServer(ep: EpisodeDetails, server: string): Promise<EpisodeServer> {
        const target = server === "default" || !server ? "vixcloud" : server;
        if (!this.getSettings().episodeServers.includes(target)) throw "Server non riconosciuto.";
        let player = await this.player(ep, target === "vixcloud");
        for (let attempt = 0; attempt < 2; attempt++) {
            const origin = new URL(player.embed).origin;
            const headers = { Referer: origin + "/", Origin: origin, "User-Agent": this.agent };
            const mp4 = target === "mp4" || (server === "default" && !player.first && !!player.mp4);
            const url = mp4 ? player.mp4 : target === "vixcloud 2" ? player.second : player.first;
            if (!url) throw "Sorgente " + target + " non disponibile.";
            if (mp4) {
                await this.checkMp4(url, headers);
            } else {
                const probe = await fetch(url, { headers, timeout: 9, noCloudflareBypass: true });
                const retryAfter = this.header(probe.headers, "Retry-After");
                if (!attempt && [502, 503, 504].includes(probe.status) && !retryAfter) {
                    player = await this.player(ep, true);
                    continue;
                }
                if (!probe.ok) throw "Playlist HLS HTTP " + probe.status;
                if (!/^#EXTM3U\b/.test((await probe.text()).trim())) throw "Playlist HLS non valida.";
            }
            const source: VideoSource = mp4
                ? { url, type: "mp4", quality: "original", label: "MP4", subtitles: [] }
                : { url, type: "m3u8", quality: "auto", subtitles: [] };
            return { server: target, headers, videoSources: [source] };
        }
        throw "Sorgente temporaneamente non disponibile.";
    }
}
