/**
 * Palinsesto AnimeUnity — plugin SeaAnime indipendente.
 *
 * Non modifica il Release Schedule di SeaAnime. Aggiunge invece una pagina
 * propria nella barra laterale con i prossimi 7 giorni del palinsesto: di base
 * filtrata sui titoli della lista dell'utente, con un interruttore per vedere tutto.
 *
 * IMPORTANTE: Seanime converte in stringa il callback di $ui.register e lo
 * riesegue in un contesto separato. Tutto ciò che il callback usa (costanti,
 * funzioni di supporto) deve quindi stare DENTRO il callback, altrimenti si
 * ottiene "ReferenceError: ... is not defined".
 * (I tipi qui sotto vengono rimossi in compilazione, quindi possono restare fuori.)
 */

type ListMedia = {
    id?: number;
    title?: { userPreferred?: string; romaji?: string; english?: string; native?: string };
    synonyms?: string[];
};

type Release = {
    anime?: { id?: number; slug?: string; title?: string; title_eng?: string; title_it?: string; title_ja?: string; images?: { poster?: string } };
    isDub?: boolean;
    releaseTime?: string | null;
    nextEpisodeNumber?: number | string;
    airedEpisodes?: { number?: number | string }[];
    isAired?: boolean;
    isLate?: boolean;
};

type DisplayItem = {
    mediaId: number;   // ID AniList, serve per aprire la pagina dell'anime in Seanime (0 se ignoto)
    inList: boolean;   // true se il titolo è nella lista dell'utente
    title: string;
    animeUrl: string;
    image?: string;
    language: string;
    episode: number;
    timestamp: number; // per l'ordinamento; MAX_SAFE_INTEGER se la data non è nota
    status: string;
};

function init() {
    $ui.register(async (ctx: any) => {
        // AnimeUnity cambia dominio spesso (.cx ora reindirizza a .cv):
        // si prova il primo, poi gli altri. Vanno anche nella allowlist del manifest.
        const BASE_URLS = ["https://animeunity.cv", "https://animeunity.cx"];
        // v4: ora si salvano tutte le uscite (anche fuori lista) con il campo inList.
        const ITEMS_KEY = "animeunity-calendar-page-items-v4";
        const UPDATED_KEY = "animeunity-calendar-page-updated";
        const ERROR_KEY = "animeunity-calendar-page-error";
        const NOTICE_KEY = "animeunity-calendar-page-notice";
        const REFRESHING_KEY = "animeunity-calendar-page-refreshing";
        // Vista scelta dall'utente: "list" (solo la sua lista, predefinita) o "all".
        const VIEW_KEY = "animeunity-calendar-page-view";
        const SELECTION_KEY = "animeunity-calendar-selection";

        // Stati della lista da NON mostrare. Si escludono solo questi (e non si
        // elencano quelli voluti) perché Seanime passa lo stato come valore Go,
        // che non sempre è una stringa JS identica: se il confronto non riesce,
        // meglio mostrare un titolo in più che svuotare tutta la lista.
        const EXCLUDED_STATUSES = ["COMPLETED", "DROPPED"];

        function statusText(value: any): string {
            if (value == null) return "";
            try {
                const v = typeof value === "object" && typeof value.valueOf === "function" ? value.valueOf() : value;
                return String(v).toUpperCase();
            } catch (_) {
                return "";
            }
        }

        function normalize(value: string): string {
            return value.normalize("NFD")
                .replace(/[̀-ͯ]/g, "")
                .toLowerCase()
                .replace(/&/g, " and ")
                .replace(/[^a-z0-9]+/g, " ")
                .trim()
                .replace(/\s+/g, " ");
        }

        function esc(value: string): string {
            return String(value).replace(/&/g, "&amp;")
                .replace(/</g, "&lt;")
                .replace(/>/g, "&gt;")
                .replace(/"/g, "&quot;")
                .replace(/'/g, "&#39;");
        }

        // I poster di AnimeUnity sono copie delle copertine AniList, il cui nome
        // contiene l'ID AniList: ".../anime/bx166442-JTkdzIQpgf8M.jpg" -> 166442.
        function anilistIdFromPoster(poster?: string): number | undefined {
            const match = /\/b?x?(\d+)-[^/]+$/.exec(poster || "");
            return match ? Number(match[1]) : undefined;
        }

        async function fetchCalendar(): Promise<{ data: Record<string, Release[]>; base: string }> {
            let lastError = "";
            for (const base of BASE_URLS) {
                try {
                    const response = await ctx.fetch(`${base}/api/calendar`, {
                        headers: { "Accept": "application/json", "User-Agent": "Mozilla/5.0" }
                    });
                    if (!response.ok) {
                        lastError = `${base} ha risposto con HTTP ${response.status}.`;
                        continue;
                    }
                    const data = await response.json();
                    if (data && typeof data === "object") return { data, base };
                    lastError = `${base} ha restituito un palinsesto non valido.`;
                } catch (e) {
                    lastError = `${base}: ${e instanceof Error ? e.message : String(e)}`;
                }
            }
            throw new Error(lastError || "Impossibile contattare AnimeUnity.");
        }

        function buildIndex(collection: any) {
            const byId = new Map<number, ListMedia>();
            const byTitle = new Map<string, ListMedia>();
            const lists = collection?.MediaListCollection?.lists || [];
            let total = 0;

            for (const list of lists) {
                for (const entry of list?.entries || []) {
                    total++;
                    const media = entry?.media as ListMedia | undefined;
                    const mediaId = Number(media?.id);
                    if (!media || !Number.isFinite(mediaId) || mediaId <= 0) continue;
                    const status = statusText(entry?.status) || statusText(list?.status);
                    if (EXCLUDED_STATUSES.some(s => status.indexOf(s) !== -1)) continue;

                    byId.set(mediaId, media);
                    const names = [
                        media.title?.userPreferred,
                        media.title?.romaji,
                        media.title?.english,
                        media.title?.native,
                        ...(media.synonyms || [])
                    ];
                    for (const name of names) {
                        const normalized = normalize(name || "");
                        if (normalized && !byTitle.has(normalized)) byTitle.set(normalized, media);
                    }
                }
            }
            return { byId, byTitle, lists: lists.length, total };
        }

        // Restituisce TUTTE le uscite; inList dice se il titolo è nella lista dell'utente.
        // index può essere null se la lista non è leggibile: allora inList è sempre false.
        function calendarItems(calendar: Record<string, Release[]>, index: ReturnType<typeof buildIndex> | null, base: string): DisplayItem[] {
            const output: DisplayItem[] = [];
            const seen = new Set<string>();

            for (const releases of Object.values(calendar)) {
                if (!Array.isArray(releases)) continue;
                for (const release of releases) {
                    const anime = release.anime;
                    if (!anime?.id || !anime?.slug) continue;

                    const candidates = [anime.title, anime.title_eng, anime.title_it, anime.title_ja]
                        .filter((t): t is string => !!t);
                    const title = candidates[0];
                    if (!title) continue;

                    // 1) ID AniList dal poster (preciso)  2) titolo (ripiego)
                    const anilistId = anilistIdFromPoster(anime.images?.poster);
                    let media = index && anilistId ? index.byId.get(anilistId) : undefined;
                    if (index && !media && !anilistId) {
                        for (const t of candidates) {
                            media = index.byTitle.get(normalize(t));
                            if (media) break;
                        }
                    }
                    // Fuori lista: l'ID dal poster basta comunque ad aprire la scheda in Seanime.
                    const mediaId = media ? Number(media.id) : (anilistId || 0);

                    // Se l'episodio è già uscito, AnimeUnity mette in nextEpisodeNumber
                    // il successivo: mostriamo invece l'ultimo uscito.
                    const aired = (release.airedEpisodes || [])
                        .map(e => Number(e?.number))
                        .filter(n => Number.isFinite(n));
                    const episode = release.isAired && aired.length
                        ? Math.max(...aired)
                        : Number(release.nextEpisodeNumber);
                    if (!Number.isFinite(episode) || episode <= 0) continue;

                    const date = release.releaseTime ? new Date(release.releaseTime) : null;
                    const hasDate = !!date && !Number.isNaN(date.getTime());

                    const language = release.isDub ? "ITA" : "SUB";
                    const key = `${anime.id}|${episode}|${language}`;
                    if (seen.has(key)) continue;
                    seen.add(key);

                    output.push({
                        mediaId,
                        inList: !!media,
                        title,
                        animeUrl: `${base}/anime/${anime.id}-${anime.slug}`,
                        image: anime.images?.poster,
                        language,
                        episode,
                        timestamp: hasDate ? date!.getTime() : Number.MAX_SAFE_INTEGER,
                        status: !hasDate ? "Data da definire"
                            : release.isLate ? "In ritardo"
                            : release.isAired ? "Disponibile" : "In arrivo"
                    });
                }
            }
            return output.sort((a, b) => a.timestamp - b.timestamp || a.title.localeCompare(b.title));
        }

        // Clic (o Invio) su un elemento con data-id -> pagina dell'anime in Seanime.
        const CLICK_SCRIPT = `<script>
            function openAnime(el) {
                if (Date.now() < (window.calendarSwipeUntil || 0)) return;
                var id = Number(el.getAttribute("data-id"));
                if (id && window.webview) window.webview.send("open-anime", { id: id });
            }
            document.addEventListener("click", function (e) {
                var el = e.target.closest("[data-id]");
                if (el) openAnime(el);
            });
            document.addEventListener("keydown", function (e) {
                var el = e.target.closest && e.target.closest("[data-id]");
                if (el && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); openAnime(el); }
            });
        </script>`;

        // Pagina del plugin, design "Poster": in alto la prossima uscita con conto alla
        // rovescia, sotto i 7 giorni come schede e una griglia di poster come le card di
        // Seanime. Vista "La mia lista"/"Tutte", filtri SUB/ITA e cambio giorno sono
        // gestiti dentro la pagina (JS), senza ridisegnare.
        function renderPage(allItems: DisplayItem[], updated: string, error: string, notice: string, refreshing: boolean, view: string): string {
            // Le date sono calcolate nel WebView, che conosce il fuso del telefono.
            const items = allItems;
            const undated = items.filter(i => i.timestamp === Number.MAX_SAFE_INTEGER);
            const selection = $store.get(SELECTION_KEY);
            const savedKey = String(selection?.day || "");
            const selectedKey = savedKey === "tbd" || /^\d{4}-\d{2}-\d{2}$/.test(savedKey) ? savedKey : "";
            const selectedLanguage = selection?.language === "ITA" ? "ITA" : selection?.language === "SUB" ? "SUB" : "all";
            const updatedMs = Number(updated) || 0;
            const updateTime = updatedMs ? "" : esc(updated);

            const statusClass = (st: string) => st === "Disponibile" ? "ok" : st === "In ritardo" ? "late" : "";

            function card(item: DisplayItem): string {
                const open = item.mediaId > 0
                    ? ` role="link" tabindex="0" data-id="${item.mediaId}" title="${esc(item.title)} · Apri scheda"`
                    : ` title="${esc(item.title)}"`;
                return `<div class="pc${item.inList ? " mine" : ""}"${open} data-lang="${item.language}" data-mine="${item.inList ? 1 : 0}" data-ep="${item.episode}" data-air="${item.timestamp === Number.MAX_SAFE_INTEGER ? "" : item.timestamp}"${item.status === "In arrivo" ? ` data-ts="${item.timestamp}"` : ""}>
                    <div class="img">${item.image ? `<img src="${esc(item.image)}" alt="" loading="lazy" decoding="async">` : ""}
                        <div class="badges"><span class="lang ${item.language}">${item.language}</span><span class="st ${statusClass(item.status)}">${esc(item.status)}</span></div>
                        <div class="when"><span class="clock">—</span><small><span class="wide-only">Episodio </span><span class="mobile-only">Ep. </span>${item.episode}<span class="rel"></span></small></div>
                    </div>
                    <div class="t">${esc(item.title)}</div>
                </div>`;
            }

            // Sempre 7 schede (anche i giorni senza uscite) + "Da definire" se serve.
            // Il numero di uscite di ogni scheda lo aggiorna la pagina in base ai filtri.
            const tabs: string[] = [];
            const panels: string[] = [];
            for (let i = 0; i < 7; i++) {
                tabs.push(`<button class="tab">
                    <span class="nm"><span class="wide-only"></span><span class="mobile-only"></span></span>
                    <strong class="mobile-only"></strong><small><span class="wide-only"></span><span class="cnt"></span><span class="mobile-only count-unit"> uscite</span></small>
                </button>`);
                panels.push(`<div class="panel"><div class="posters"></div></div>`);
            }
            if (undated.length) {
                tabs.push(`<button class="tab" data-k="tbd" data-label="Da definire" title="Da definire"><span class="nm"><span class="wide-only">Da definire</span><span class="mobile-only">Senza data</span></span><strong class="mobile-only">–</strong><small><span class="wide-only">senza data · </span><span class="cnt">${undated.length}</span><span class="mobile-only count-unit"> uscite</span></small></button>`);
                panels.push(`<div class="panel" data-k="tbd"><div class="posters"></div></div>`);
            }

            // La pagina sceglie la prossima uscita in base ai filtri.
            const hero = items.some(i => i.status === "In arrivo") ? `
                <div class="hero" id="hero" role="link" tabindex="0" title="Apri scheda" style="display:none">
                    <div class="hbg"><img id="h-bg" src="" alt=""></div><div class="hgrad"></div>
                    <div class="hin">
                        <img class="hposter" id="h-poster" src="" alt="">
                        <div>
                            <div class="eyebrow"><span class="wide-only">Prossima uscita · </span><span class="mobile-only">Prossima · </span><span id="h-when"></span></div>
                            <h2 id="h-title"></h2>
                            <div class="hm"><span class="lang" id="h-lang"></span> <span id="h-ep"></span></div>
                            <div class="count" id="h-count" role="timer">
                                <div id="d-wrap"><b id="days"></b><small>giorni</small></div>
                                <div><b id="hours"></b><small>ore</small></div>
                                <div><b id="minutes"></b><small>minuti</small></div>
                                <div class="sec"><b id="seconds"></b><small>secondi</small></div>
                            </div>
                        </div>
                    </div>
                </div>` : "";

            const message = (error ? `<div class="error"><b>Non riesco ad aggiornare:</b> ${esc(error)}</div>` : "")
                + (notice ? `<div class="error warn"><span class="wide-only"><b>Attenzione:</b> ${esc(notice)}</span><details class="mobile-only"><summary>${notice.includes("vuota") ? "La tua lista è vuota" : "Informazioni sulla tua lista"}</summary>${esc(notice)}</details></div>` : "");
            const isAll = view === "all";

            return `<!doctype html><html lang="it"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>
                :root{--line:rgb(255 255 255 / .09);--panel:rgb(255 255 255 / .04);--muted:#9ca3af;--accent:#f59e0b;--ita:#2563eb}
                *{box-sizing:border-box}
                html,body{margin:0;background:transparent;color:#e5e7eb;font-family:Inter,system-ui,-apple-system,Segoe UI,sans-serif;color-scheme:dark}
                body{padding:28px 32px 56px;max-width:1500px;margin:0 auto}
                .lang{flex:none;font-size:10px;font-weight:800;letter-spacing:.03em;padding:2px 6px;border-radius:4px;background:rgb(0 0 0 / .55);color:#f1f5f9;border:1px solid rgb(255 255 255 / .18)}
                .lang.ITA{background:var(--ita);border-color:transparent;color:#fff}
                .st{font-size:11px;font-weight:700;padding:2px 8px;border-radius:99px;background:rgb(0 0 0 / .6);color:#e5e7eb;white-space:nowrap}
                .st.ok{background:rgb(22 163 74 / .85);color:#fff}
                .st.late{background:rgb(234 88 12 / .85);color:#fff}

                /* Prossima uscita */
                .hero{position:relative;border-radius:18px;overflow:hidden;margin-bottom:26px;min-height:250px;display:flex;align-items:flex-end;border:1px solid var(--line);cursor:pointer}
                .hbg{position:absolute;inset:0}
                .hbg img{width:100%;height:100%;object-fit:cover;object-position:center 25%;filter:blur(24px) saturate(1.4) brightness(.6);transform:scale(1.2)}
                .hgrad{position:absolute;inset:0;background:linear-gradient(90deg,rgb(10 7 16 / .95) 0%,rgb(10 7 16 / .6) 55%,transparent)}
                .hin{position:relative;display:flex;gap:24px;align-items:flex-end;padding:26px 30px}
                .hposter{width:140px;height:200px;border-radius:12px;object-fit:cover;box-shadow:0 18px 40px -12px rgba(0,0,0,.8);transition:transform .25s}
                .hero:hover .hposter{transform:translateY(-4px) rotate(-1deg)}
                .eyebrow{font-size:12px;font-weight:800;letter-spacing:.08em;text-transform:uppercase;color:var(--accent)}
                .hero h2{margin:6px 0 8px;font-size:32px;line-height:1.1}
                .hm{display:flex;gap:10px;align-items:center;color:#d1d5db;font-size:15px}
                .count{margin-top:14px;display:flex;gap:10px}
                .count div{background:rgb(255 255 255 / .1);border:1px solid rgb(255 255 255 / .15);border-radius:10px;padding:8px 12px;text-align:center;min-width:64px}
                .count b{display:block;font-size:22px;font-variant-numeric:tabular-nums}
                .count small{color:var(--muted);font-size:11px}
                .count .sec b{color:#fbbf24}
                .when .rel{color:#fbbf24;font-weight:700}
                .when .rel:not(:empty)::before{content:" · "}

                /* Intestazione e strumenti */
                .top{display:flex;align-items:flex-end;justify-content:space-between;gap:16px;margin-bottom:18px;flex-wrap:wrap}
                .top h1{margin:0;font-size:28px;font-weight:800;letter-spacing:-.01em}
                .top .sub{color:var(--muted);font-size:14px;margin-top:4px}
                .legend{display:none;color:var(--accent);font-weight:600}
                .view-all .legend{display:inline}
                .tools{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
                .seg{display:flex;background:var(--panel);border:1px solid var(--line);border-radius:99px;padding:3px}
                .sg{font:inherit;font-size:13px;font-weight:700;color:#d1d5db;background:transparent;border:0;border-radius:99px;padding:5px 12px;cursor:pointer;display:flex;gap:6px;align-items:center}
                .sg .n{font-size:11px;font-weight:700;padding:1px 6px;border-radius:99px;background:rgb(255 255 255 / .1)}
                .sg.on{background:var(--accent);color:#000}.sg.on .n{background:rgb(0 0 0 / .18)}
                .sep{width:1px;height:22px;background:var(--line);margin:0 2px}
                .chip{font:inherit;font-size:13px;font-weight:600;color:#e5e7eb;background:var(--panel);border:1px solid var(--line);border-radius:99px;padding:6px 13px;cursor:pointer}
                .chip.on{background:rgb(255 255 255 / .14);border-color:rgb(255 255 255 / .3)}
                .btn{font:inherit;font-size:13px;font-weight:700;color:#000;background:#fff;border:0;border-radius:99px;padding:7px 14px;cursor:pointer;display:flex;gap:6px;align-items:center}
                .btn:disabled{background:rgb(255 255 255 / .2);color:#d1d5db;cursor:default}
                .btn:disabled .ic{animation:spin 1s linear infinite}
                @keyframes spin{to{transform:rotate(360deg)}}

                /* Giorni */
                .tabs{display:flex;gap:8px;margin-bottom:20px;flex-wrap:wrap}
                .tab{font:inherit;color:#e5e7eb;background:var(--panel);border:1px solid var(--line);border-radius:12px;padding:9px 14px;cursor:pointer;text-align:left}
                .tab .nm{display:block;font-size:14px;font-weight:700}
                .tab small{display:block;color:var(--muted);font-size:12px;margin-top:1px}
                .tab:hover{background:rgb(255 255 255 / .08)}
                .tab.zero{opacity:.5}
                .tab.on{background:#fff;color:#000;border-color:#fff;opacity:1}.tab.on small{color:#444}
                .panel{display:none}.panel.on{display:block}

                /* Poster */
                .posters{display:grid;grid-template-columns:repeat(auto-fill,minmax(170px,1fr));gap:20px 18px}
                .pc{outline:none}
                .pc[data-id]{cursor:pointer}
                .pc .img{position:relative;aspect-ratio:2/3;border-radius:12px;overflow:hidden;background:#2a2235;transition:transform .2s ease,box-shadow .2s ease}
                .pc[data-id]:hover .img,.pc[data-id]:focus .img{transform:translateY(-4px);box-shadow:0 14px 30px -12px rgba(0,0,0,.8)}
                .pc .img img{width:100%;height:100%;object-fit:cover;display:block}
                .pc .img::after{content:"";position:absolute;inset:0;background:linear-gradient(to top,rgb(0 0 0 / .85),transparent 45%)}
                .view-all .pc.mine .img{outline:2px solid var(--accent);outline-offset:-2px}
                .view-all .pc.mine .t::before{content:"★ ";color:var(--accent)}
                .badges{position:absolute;top:8px;left:8px;right:8px;display:flex;justify-content:space-between;gap:6px;z-index:1}
                .when{position:absolute;left:10px;bottom:9px;z-index:1;font-weight:700;font-size:15px;font-variant-numeric:tabular-nums}
                .when small{display:block;font-weight:500;color:#d1d5db;font-size:12px}
                .pc .t{margin-top:9px;font-size:15px;font-weight:650;line-height:1.25;overflow:hidden;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical}
                .pc:hover .t{color:#fff}
                .nores{color:var(--muted);font-size:14px;padding:12px 2px;display:none}

                .empty,.error{border-radius:14px;padding:20px 22px;background:var(--panel);border:1px solid var(--line);margin-bottom:22px}
                .empty{display:none}
                .empty h2{margin:0 0 6px;font-size:18px}.empty p{margin:0;color:var(--muted)}
                .error{border-color:#7f1d1d;background:rgb(127 29 29 / .25);color:#fecaca}
                .error.warn{border-color:#78350f;background:rgb(120 53 15 / .25);color:#fde68a}
                .mobile-only{display:none}
                .filters,.languages{display:contents}
                button:focus-visible,.hero[data-id]:focus-visible,.pc[data-id]:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
                .hero:not([data-id]){cursor:default}
                .pc .img img,.hposter{background:#24232e}
                .pc .img img.missing,.hbg img.missing{visibility:hidden}
                .btn svg{width:18px;height:18px;display:block}
                .tabs,.filters,.btn,.hero,.pc{touch-action:manipulation}
                @media(max-width:760px), (max-width:980px) and (pointer:coarse){
                    :root{--accent:#ff8bad;--muted:#b3b0c1;--panel:#1a1924;--line:#ffffff12;--ita:#5146ac}
                    html,body{-webkit-text-size-adjust:100%;text-size-adjust:100%;font-family:system-ui,-apple-system,Segoe UI,sans-serif}
                    body{padding:10px clamp(12px,4vw,20px) 18px;display:grid;grid-template-columns:minmax(0,1fr) 44px;column-gap:8px;align-items:center;color:#faf8ff}
                    body>*{grid-column:1/-1;min-width:0}
                    .mobile-only{display:inline}
                    .wide-only,.top .sep,.sg .n,.btn .lb,.tab .wide-only{display:none}
                    .top,.tools{display:contents}
                    .heading{grid-area:1/1/2/2;min-width:0}
                    .top h1{font-size:clamp(18px,5.25vw,23px);line-height:1.2;letter-spacing:-.56px;font-weight:720}
                    .top .sub{font-size:12px;line-height:1.35;margin-top:3px}
                    button,.pc,.hero{-webkit-tap-highlight-color:transparent}
                    button{touch-action:manipulation}
                    .btn{grid-area:1/2/2/3;background:#ffffff0b;border:1px solid var(--line);border-radius:13px;width:44px;height:44px;justify-content:center;padding:0;color:var(--accent)}
                    .btn svg{width:20px;height:20px}
                    .btn:active,.pc[data-id]:active .img,.hero[data-id]:active{opacity:.79}
                    .btn:disabled{background:var(--panel)}
                    .error{margin:10px 0 0;padding:10px 12px;font-size:12px;line-height:1.5;border-radius:12px;overflow-wrap:anywhere}
                    .warn .wide-only{display:none}
                    .error.warn{background:transparent;border:0;color:var(--muted);padding:0 2px}
                    .warn details{display:block}
                    .warn summary{cursor:pointer;line-height:1.55}
                    .hero{margin:13px 0 0;min-height:0;border-radius:16px;background:#1a1924;align-items:stretch}
                    .hbg img{filter:blur(16px) saturate(1.3) brightness(.66)}
                    .hgrad{background:linear-gradient(100deg,#10101840,#12121df2 86%),linear-gradient(0deg,#1010197a,transparent)}
                    .hin{display:grid;grid-template-columns:clamp(78px,22vw,104px) minmax(0,1fr);align-items:center;gap:clamp(10px,3.7vw,18px);width:100%;padding:12px}
                    .hin>div{min-width:0}
                    .hposter{width:100%;height:auto;aspect-ratio:2/3;border-radius:10px;box-shadow:0 5px 16px #0005}
                    .hero:hover .hposter{transform:none}
                    .eyebrow{font-size:10px;line-height:1.35;letter-spacing:.045em;font-weight:750;color:#ffadca}
                    .hero h2{font-size:clamp(17px,4.7vw,22px);line-height:1.18;letter-spacing:-.36px;margin:5px 0 7px;overflow:hidden;overflow-wrap:anywhere;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical}
                    .hm{gap:7px;font-size:12px;color:#edebf6}
                    .lang,.st{font-size:10px;font-weight:750;padding:3px 6px;line-height:1.12;border-radius:6px;white-space:nowrap;letter-spacing:.01em}
                    .lang{background:#151523e8}
                    .lang.ITA{background:var(--ita)}
                    .st{background:#171523e6;color:#fff}
                    .st.ok{background:#0b533eea;color:#c5ffe1}
                    .st.late{background:#793e15ed;color:#ffe1b6}
                    .count{display:flex;gap:5px;margin-top:9px;max-width:229px}
                    .count div{flex:1 1 0;min-width:0;max-width:54px;padding:4px 0 5px;background:#ffffff0e;border-radius:8px;border-color:#ffffff12}
                    .count b{font-size:16px;line-height:1.12;letter-spacing:-.2px;font-weight:720}
                    .count small{display:block;font-size:9px;line-height:1.2;color:#ccccda;margin-top:2px}
                    .count .sec b,.when .rel{color:#ffa3bf}
                    .filters{grid-column:1/-1;min-width:0;display:flex;gap:9px;justify-content:space-between;align-items:stretch;margin:13px 0 10px}
                    .seg,.languages{display:flex;align-items:stretch;border-radius:12px;background:var(--panel);padding:2px;border:1px solid var(--line)}
                    .seg{flex:1.16}
                    .languages{flex:1}
                    .sg,.chip{display:flex;flex:1 0 auto;justify-content:center;align-items:center;gap:4px;min-width:42px;min-height:41px;padding:0 6px;color:#c6c3d2;background:none;border:none;border-radius:9px;font-size:12px;font-weight:650;line-height:1.1;white-space:nowrap}
                    .sg.on{background:var(--accent);color:#260f1b}
                    .chip.on{background:#ff84a929;color:#ffafc6}
                    .sg[data-v=list]{flex-grow:1.3}
                    .tabs{position:relative;display:flex;gap:6px;overflow-x:auto;overscroll-behavior-x:contain;flex-wrap:nowrap;scroll-snap-type:x proximity;scrollbar-width:none;touch-action:pan-x pan-y pinch-zoom;margin:0 -3px 10px;padding:3px}
                    .tabs::-webkit-scrollbar{display:none}
                    .tab{flex:1 0 57px;min-width:0;padding:7px 3px;border-radius:12px;text-align:center;scroll-snap-align:center;background:#191923}
                    .tab.zero{opacity:.64}
                    .tab .nm{font-size:11px;line-height:1.1;font-weight:600;white-space:nowrap}
                    .tab strong{display:block;font-size:18px;line-height:1.2;margin:3px auto;font-variant-numeric:tabular-nums}
                    .tab small{display:block;font-size:10px;line-height:1.1;white-space:nowrap}
                    .tab.on{border-color:#ff8bad9c;background:#ff789e1f;color:#ffabc4;opacity:1}
                    .tab.on small{color:#ffb5cd}
                    .tab.on strong{color:#fff}
                    .posters{grid-template-columns:repeat(2,minmax(0,1fr));gap:16px 11px}
                    .pc{min-width:0;touch-action:pan-y pinch-zoom}
                    .panel,.nores{touch-action:pan-y pinch-zoom}
                    .pc .img{aspect-ratio:4/5;border-radius:12px;background:linear-gradient(135deg,#30273d,#191923)}
                    .pc .img::after{background:linear-gradient(180deg,#0b0b1373,transparent 30%,transparent 50%,#090911ea)}
                    .pc[data-id]:hover .img,.pc[data-id]:focus .img{transform:none;box-shadow:none}
                    .badges{top:7px;left:7px;right:7px;gap:3px;align-items:center}
                    .when{left:10px;right:8px;bottom:9px;color:white;font-size:18px;line-height:1.12;font-weight:750;letter-spacing:-.4px;text-shadow:0 1px 5px #090911aa}
                    .when small{margin-top:4px;font-size:11.5px;font-weight:600;letter-spacing:0;color:#efeff6}
                    .pc .t{font-size:14px;line-height:1.32;letter-spacing:-.18px;font-weight:620;margin:7px 2px 0;overflow-wrap:anywhere}
                    .view-all .pc.mine .img{outline-offset:0}
                    .empty,.nores{padding:15px 14px;border:1px solid var(--line);border-radius:14px;background:#ffffff06;text-align:center;font-size:13px;line-height:1.5;color:var(--muted);margin:0}
                    .empty{order:2}
                    .empty h2{font-size:16px;color:#faf8ff;letter-spacing:-.25px}
                    .empty button,.nores button{display:inline-flex;align-items:center;justify-content:center;margin-top:9px;min-height:42px;padding:0 14px;border:0;border-radius:10px;font:inherit;font-weight:700;color:#ffabc4;background:#ff789e18;cursor:pointer}
                    .nores button{display:flex;margin-inline:auto}
                    [hidden]{display:none!important}
                }
                @media(max-width:349px){
                    .filters{flex-wrap:wrap;gap:6px}
                    .filters .seg,.filters .languages{flex:1 0 100%}
                    .sg .n{display:inline}
                    .hin{padding:10px;gap:10px;grid-template-columns:70px minmax(0,1fr)}
                    .eyebrow{font-size:9px}
                    .count small{font-size:8px}
                    .badges{left:5px;right:5px;top:6px}
                    .badges span{font-size:9px;padding-inline:4px}
                    .when small{font-size:10px}
                }
                @media(max-width:289px){
                    .hin{display:block}.hposter{display:none}.posters{grid-template-columns:minmax(0,1fr)}
                }
                @media(min-width:430px) and (max-width:760px), (min-width:430px) and (max-width:980px) and (pointer:coarse){
                    .posters{grid-template-columns:repeat(3,minmax(0,1fr))}
                    .sg .n{display:inline}
                    .sg,.chip{font-size:13px}
                    .badges span{font-size:9px;padding-inline:4px}
                    .when small{font-size:11px}
                }
                @media(min-width:620px) and (max-width:760px), (min-width:620px) and (max-width:980px) and (pointer:coarse){
                    .posters{grid-template-columns:repeat(4,minmax(0,1fr))}
                    .hin{grid-template-columns:90px minmax(0,1fr)}
                }
                @media(prefers-reduced-motion:reduce){*{animation:none!important;transition:none!important}}
            </style></head><body class="${isAll ? "view-all" : "view-list"}">
                ${message}${hero}
                <div class="top">
                    <div class="heading">
                        <h1><span class="wide-only">Prossimi 7 giorni</span><span class="mobile-only">Palinsesto AnimeUnity</span></h1>
                        <div class="sub"><span class="wide-only"><span id="range"></span> · <span id="total">${items.length}</span> <span id="sum">uscite</span> · aggiornato: <span id="last-update" data-ms="${updatedMs}">${updateTime}</span> <span class="legend">· ★ nella tua lista</span></span>
                        <span class="mobile-only"><span id="short-range"></span> · <span id="updated">${refreshing ? "Aggiornamento…" : updateTime}</span></span></div>
                    </div>
                    <div class="tools">
                        <div class="filters"><div class="seg" role="group" aria-label="Quali uscite mostrare">
                            <button class="sg${isAll ? "" : " on"}" data-v="list" title="Solo i titoli della tua lista">La mia lista <span class="n" id="n-list"></span></button>
                            <button class="sg${isAll ? " on" : ""}" data-v="all" title="Tutto il palinsesto AnimeUnity">Tutte <span class="n" id="n-all"></span></button>
                        </div>
                        <span class="sep"></span>
                        <div class="languages" role="group" aria-label="Lingua">
                            <button class="chip" data-f="all">Tutti</button><button class="chip" data-f="SUB">SUB</button><button class="chip" data-f="ITA">ITA</button>
                        </div></div>
                        <button class="btn" aria-label="Aggiorna palinsesto" title="Aggiorna" id="refresh" ${refreshing ? "disabled" : ""}><span class="ic"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 5v6h-6M4 19v-6h6M5 8a8 8 0 0 1 14.6 1.5M19 16a8 8 0 0 1-14.6-1.5"/></svg></span><span class="lb">${refreshing ? "Aggiorno…" : "Aggiorna"}</span></button>
                    </div>
                </div>
                <div class="empty" id="empty"><h2>Nessuna uscita trovata</h2><p id="empty-msg"></p><span class="mobile-only"><button id="reset">Mostra tutte le uscite</button></span></div>
                <div class="tabs" role="group" aria-label="Scegli giorno">${tabs.join("")}</div>
                ${panels.join("")}
                <div id="pool" hidden>${items.map(card).join("")}</div>
                <div class="nores" role="status">Nessuna uscita per questo giorno.<div class="mobile-only"><button id="jump"></button></div></div>
            ${CLICK_SCRIPT}
            <script>
                (function () {
                    var current = "${selectedKey}", filter = "${selectedLanguage}", view = "${isAll ? "all" : "list"}";
                    var tabs = document.querySelectorAll(".tab"), panels = document.querySelectorAll(".panel");
                    var nores = document.querySelector(".nores");
                    var upcoming = [];
                    var hero = document.getElementById("hero");
                    var heroIdx = -1;

                    function pad(n) { return (n < 10 ? "0" : "") + n; }
                    // Il runtime del plugin può essere in UTC. Il WebView segue il fuso
                    // del dispositivo e applica l'ora legale a ciascuna singola uscita.
                    var weekDays = ["Domenica","Lunedì","Martedì","Mercoledì","Giovedì","Venerdì","Sabato"];
                    var months = ["gennaio","febbraio","marzo","aprile","maggio","giugno","luglio","agosto","settembre","ottobre","novembre","dicembre"];
                    var cards = document.querySelectorAll("#pool .pc");
                    var tomorrowAt = 0, zone;
                    function localKey(d) { return d.getFullYear() + "-" + pad(d.getMonth()+1) + "-" + pad(d.getDate()); }
                    function localTime(d) { return pad(d.getHours()) + ":" + pad(d.getMinutes()); }
                    function datePart(day, short) {
                        var month = months[day.getMonth()];
                        return day.getDate() + " " + (short ? month.slice(0,3) : month);
                    }
                    function buildWeek() {
                        var now = new Date();
                        var days = [], names = [], dates = [];
                        tomorrowAt = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).getTime();
                        zone = now.getTimezoneOffset();
                        for (var i = 0; i < 7; i++) {
                            var d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + i);
                            var name = i === 0 ? "Oggi" : i === 1 ? "Domani" : weekDays[d.getDay()];
                            var label = (i < 2 ? name + " · " + weekDays[d.getDay()].toLowerCase() : name) + " " + datePart(d);
                            var tab = tabs[i], key = localKey(d);
                            days.push(key); dates.push(d); names.push(name);
                            tab.setAttribute("data-k", key);
                            tab.setAttribute("data-label", label);
                            tab.title = label;
                            tab.querySelector(".nm .wide-only").textContent = name;
                            tab.querySelector(".nm .mobile-only").textContent = i < 2 ? name : name.slice(0,3);
                            tab.querySelector("strong").textContent = d.getDate();
                            tab.querySelector("small .wide-only").textContent = datePart(d) + " · ";
                            panels[i].setAttribute("data-k", key);
                        }
                        if (tabs.length > 7) days.push("tbd");
                        if (days.indexOf(current) < 0) current = days[0];
                        document.getElementById("range").textContent = datePart(now) + " – " + datePart(dates[6]);
                        document.getElementById("short-range").textContent = datePart(now,true) + " – " + datePart(dates[6],true);
                        var updated = Number(document.getElementById("last-update").dataset.ms);
                        if (updated > 0) {
                            var stamp = new Date(updated);
                            document.getElementById("last-update").textContent = pad(stamp.getDate()) + "/" + pad(stamp.getMonth()+1) + " alle " + localTime(stamp);
                            if (!document.getElementById("refresh").disabled) document.getElementById("updated").textContent = "Agg. " + localTime(stamp);
                        }
                        upcoming = [];
                        heroIdx = -1;
                        cards.forEach(function (c) {
                            var ms = Number(c.dataset.air), air = new Date(ms);
                            var k = days.indexOf(c.dataset.air ? localKey(air) : "tbd");
                            if (k < 0) { c.remove(); return; }
                            panels[k].firstElementChild.appendChild(c);
                            if (!c.dataset.air) return;
                            c.querySelector(".clock").textContent = localTime(air);
                            if (c.dataset.ts && ms > now.getTime()) {
                                var img = c.querySelector(".img img");
                                upcoming.push({
                                    id:Number(c.dataset.id || 0), title:c.querySelector(".t").textContent,
                                    image:img ? img.getAttribute("src") : "", lang:c.dataset.lang, ep:c.dataset.ep,
                                    mine:c.dataset.mine === "1", ts:ms, when:names[k] + " alle " + localTime(air)
                                });
                            }
                        });
                        upcoming.sort(function(a,b) { return a.ts - b.ts; });
                    }
                    buildWeek();

                    function langOk(lang) { return filter === "all" || lang === filter; }
                    function matches(lang, mine) { return langOk(lang) && (view === "all" || mine); }

                    function textIfChanged(node, value) {
                        if (node.textContent !== value) node.textContent = value;
                    }
                    function mark(node, selected) {
                        node.classList.toggle("on", selected);
                        node.setAttribute("aria-pressed", selected ? "true" : "false");
                    }
                    var jump = document.getElementById("jump");
                    var rail = document.querySelector(".tabs");
                    function revealDay() {
                        var active = rail.querySelector(".on");
                        if (!active || rail.scrollWidth <= rail.clientWidth) return;
                        var left = active.offsetLeft, right = left + active.offsetWidth;
                        if (left < rail.scrollLeft + 2 || right > rail.scrollLeft + rail.clientWidth - 2) {
                            rail.scrollLeft = left - (rail.clientWidth - active.offsetWidth) / 2;
                        }
                    }
                    function persist() {
                        if (window.webview) window.webview.send("selection", {day:current, language:filter});
                    }
                    function selectDay(t) {
                        if (!t || t.getAttribute("data-k") === current) return;
                        current = t.getAttribute("data-k");
                        apply();
                        persist();
                    }

                    function apply() {
                        document.body.className = view === "all" ? "view-all" : "view-list";
                        document.querySelectorAll(".sg").forEach(function (s) { mark(s, s.getAttribute("data-v") === view); });
                        document.querySelectorAll(".chip").forEach(function (c) { mark(c, c.getAttribute("data-f") === filter); });
                        var visible = 0, total = 0, nList = 0, nAll = 0;
                        panels.forEach(function (p) {
                            var key = p.getAttribute("data-k"), on = key === current, count = 0;
                            p.classList.toggle("on", on);
                            p.querySelectorAll(".pc").forEach(function (c) {
                                var lang = c.getAttribute("data-lang"), mine = c.getAttribute("data-mine") === "1";
                                if (langOk(lang)) { nAll++; if (mine) nList++; }
                                var show = matches(lang, mine);
                                c.style.display = show ? "" : "none";
                                if (show) { count++; total++; if (on) visible++; }
                            });
                            var tab = document.querySelector('.tab[data-k="' + key + '"]');
                            if (tab) {
                                tab.querySelector(".cnt").textContent = count;
                                tab.classList.toggle("zero", !count);
                                var unit = count === 1 ? " uscita" : " uscite";
                                tab.querySelector(".count-unit").textContent = unit;
                                tab.setAttribute("aria-label", tab.getAttribute("data-label") + ", " + count + unit);
                            }
                        });
                        tabs.forEach(function (t) { mark(t, t.getAttribute("data-k") === current); });
                        revealDay();
                        document.getElementById("n-list").textContent = nList;
                        document.getElementById("n-all").textContent = nAll;
                        document.getElementById("total").textContent = total;
                        document.getElementById("sum").textContent = view === "all" ? "uscite in totale" : "uscite dalla tua lista";
                        document.getElementById("empty").style.display = total ? "none" : "block";
                        document.getElementById("empty-msg").textContent = view === "all"
                            ? "Il palinsesto AnimeUnity non ha uscite con questi filtri nei prossimi 7 giorni."
                            : "Nessun titolo della tua lista (In corso, Da guardare, In pausa) esce nei prossimi 7 giorni con questi filtri. Premi «Tutte» per vedere l'intero palinsesto.";
                        nores.style.display = total && !visible ? "block" : "none";
                        document.getElementById("reset").hidden = view === "all" && filter === "all";
                        if (total && !visible) {
                            var first = document.querySelector(".tab:not(.zero)");
                            var next = document.querySelector(".tab.on ~ .tab:not(.zero)") || first;
                            jump.textContent = "Vai a " + next.getAttribute("data-label").toLowerCase();
                            jump.onclick = function () { selectDay(next); };
                        }
                        heroIdx = -1;
                        tick();
                    }

                    function showHero(idx) {
                        var it = upcoming[idx];
                        heroIdx = idx;
                        if (it.id) hero.setAttribute("data-id", it.id); else hero.removeAttribute("data-id");
                        hero.setAttribute("role", it.id ? "link" : "group");
                        hero.tabIndex = it.id ? 0 : -1;
                        hero.title = it.id ? "Apri " + it.title : it.title;
                        ["h-bg","h-poster"].forEach(function (key) {
                            var image = document.getElementById(key);
                            image.classList.toggle("missing", !it.image);
                            if (it.image) image.src = it.image; else image.removeAttribute("src");
                        });
                        document.getElementById("h-when").textContent = it.when;
                        document.getElementById("h-title").textContent = it.title;
                        var lang = document.getElementById("h-lang");
                        lang.textContent = it.lang; lang.className = "lang " + it.lang;
                        document.getElementById("h-ep").textContent = "Episodio " + it.ep;
                    }
                    function relText(ms) {
                        var m = Math.ceil(ms / 60000);
                        if (m >= 24 * 60) return "";
                        if (m < 60) return "tra " + m + " min";
                        return "tra " + Math.floor(m / 60) + " h " + pad(m % 60) + " min";
                    }
                    // Tempo reale: ogni secondo aggiorna il conto alla rovescia, passa alla
                    // prossima uscita quando quella corrente esce e segna "Disponibile" sui poster.
                    function tick() {
                        if (document.hidden) return;
                        var now = Date.now();
                        if (now >= tomorrowAt || new Date(now).getTimezoneOffset() !== zone || localKey(new Date(now)) !== tabs[0].dataset.k) {
                            buildWeek();
                            apply();
                            return;
                        }
                        if (hero) {
                            var idx = -1;
                            for (var i = 0; i < upcoming.length; i++) {
                                if (upcoming[i].ts > now && matches(upcoming[i].lang, upcoming[i].mine)) { idx = i; break; }
                            }
                            if (idx < 0) {
                                hero.style.display = "none";
                            } else {
                                hero.style.display = "";
                                if (idx !== heroIdx) showHero(idx);
                                var s = Math.floor((upcoming[idx].ts - now) / 1000);
                                var d = Math.floor(s / 86400), h = Math.floor(s % 86400 / 3600), m = Math.floor(s % 3600 / 60), sec = s % 60;
                                document.getElementById("d-wrap").hidden = !d;
                                textIfChanged(document.getElementById("days"), String(d));
                                textIfChanged(document.getElementById("hours"), pad(h));
                                textIfChanged(document.getElementById("minutes"), pad(m));
                                textIfChanged(document.getElementById("seconds"), pad(sec));
                            }
                        }
                        document.querySelectorAll(".panel.on .pc[data-ts]").forEach(function (c) {
                            var left = Number(c.getAttribute("data-ts")) - now;
                            var rel = c.querySelector(".rel");
                            if (left <= 0) {
                                var st = c.querySelector(".st");
                                st.textContent = "Disponibile"; st.className = "st ok";
                                if (rel) rel.textContent = "";
                                c.removeAttribute("data-ts");
                            } else if (rel && c.style.display !== "none") {
                                textIfChanged(rel, relText(left));
                            }
                        });
                    }

                    tabs.forEach(function (t, i) {
                        t.addEventListener("click", function () { selectDay(t); });
                        t.addEventListener("keydown", function (e) {
                            var next = e.key === "ArrowRight" ? i+1 : e.key === "ArrowLeft" ? i-1 :
                                e.key === "Home" ? 0 : e.key === "End" ? tabs.length-1 : -1;
                            if (!tabs[next]) return;
                            e.preventDefault();
                            selectDay(tabs[next]);
                            tabs[next].focus({preventScroll:true});
                        });
                    });
                    var gesture;
                    document.addEventListener("pointerdown", function (e) {
                        gesture = null;
                        if (!e.isPrimary || e.button !== 0 || !e.target.closest(".panel.on,.nores")) return;
                        if (!window.matchMedia("(max-width:760px), (max-width:980px) and (pointer:coarse)").matches) return;
                        gesture = {x:e.clientX, y:e.clientY, id:e.pointerId};
                    }, {passive:true});
                    document.addEventListener("pointercancel", function () { gesture = null; });
                    document.addEventListener("pointerup", function (e) {
                        var start = gesture;
                        gesture = null;
                        if (!start || start.id !== e.pointerId) return;
                        var dx = e.clientX - start.x, dy = e.clientY - start.y;
                        if (Math.abs(dx) < 48 || Math.abs(dx) <= Math.abs(dy) * 1.5) return;
                        window.calendarSwipeUntil = Date.now() + 320;
                        var index = Array.prototype.indexOf.call(tabs, rail.querySelector(".on"));
                        selectDay(tabs[index + (dx < 0 ? 1 : -1)]);
                    }, {passive:true});
                    window.addEventListener("resize", revealDay);
                    document.querySelectorAll(".chip").forEach(function (c) {
                        c.addEventListener("click", function () {
                            filter = c.getAttribute("data-f");
                            apply();
                            persist();
                        });
                    });
                    function setView(next) {
                        view = next;
                        apply();
                        if (window.webview) window.webview.send("set-view", {view:view});
                    }
                    document.querySelectorAll(".sg").forEach(function (s) {
                        s.addEventListener("click", function () { setView(s.getAttribute("data-v")); });
                    });
                    document.getElementById("reset").onclick = function () {
                        filter = "all";
                        setView("all");
                        persist();
                    };
                    document.addEventListener("error", function (e) {
                        if (e.target.tagName === "IMG") e.target.classList.add("missing");
                    }, true);
                    document.addEventListener("visibilitychange", function () { if (!document.hidden) tick(); });
                    apply();
                    setInterval(tick, 1000);

                    // Tasto Aggiorna -> il plugin riceve "refresh"
                    var btn = document.getElementById("refresh");
                    btn.addEventListener("click", function () {
                        if (!window.webview || btn.disabled) return;
                        btn.disabled = true;
                        btn.querySelector(".lb").textContent = "Aggiorno…";
                        document.getElementById("updated").textContent = "Aggiornamento…";
                        window.webview.send("refresh", {});
                    });
                })();
            </script></body></html>`;
        }

        // showSpinner: ridisegna subito la pagina con "Aggiorno…".
        // ATTENZIONE: va passato false per il primo aggiornamento, che parte mentre
        // Seanime sta ancora avviando il plugin. Un page.update() in quel momento fa
        // girare il disegno della pagina in parallelo all'avvio sullo stesso motore JS:
        // il plugin si blocca (niente voce nella barra laterale, Seanime si pianta
        // quando lo si disattiva). Dopo il primo "await" non c'è più questo rischio.
        async function refreshCalendar(showSpinner: boolean) {
            if ($store.get(REFRESHING_KEY)) return; // già in corso
            $store.set(REFRESHING_KEY, true);
            if (showSpinner) page.update();
            try {
                const { data: rawCalendar, base } = await fetchCalendar();

                // Se la lista non si legge, il palinsesto si mostra lo stesso (vista "Tutte").
                let index: ReturnType<typeof buildIndex> | null = null;
                let notice = "";
                try {
                    let collection: any;
                    try {
                        collection = await $anilist.getAnimeCollection(true);
                    } catch (_) {
                        // Funziona con account locali e quando AniList non risponde.
                        collection = await $anilist.getAnimeCollection(false);
                    }
                    index = buildIndex(collection);
                    if (index.byId.size === 0) {
                        notice = index.total === 0
                            ? `La lista SeaAnime/AniList risulta vuota (${index.lists} liste lette).`
                            : `Lette ${index.total} voci in ${index.lists} liste, ma nessuna utilizzabile (tutte completate/abbandonate?).`;
                    }
                } catch (e) {
                    notice = `Non riesco a leggere la tua lista (${e instanceof Error ? e.message : String(e)}).`;
                }
                if (notice) notice += " Con «Tutte» vedi comunque l'intero palinsesto.";

                const items = calendarItems(rawCalendar, index, base);
                const updated = String(Date.now());

                $store.set(ITEMS_KEY, items);
                $store.set(UPDATED_KEY, updated);
                $store.set(ERROR_KEY, "");
                $store.set(NOTICE_KEY, notice);
                $storage.set(ITEMS_KEY, items);
                $storage.set(UPDATED_KEY, updated);
            } catch (error) {
                const message = error instanceof Error ? error.message : "Aggiornamento non riuscito.";
                console.error("AnimeUnity calendar page error:", error);
                $store.set(ERROR_KEY, message);
            }
            $store.set(REFRESHING_KEY, false);
            page.update();
        }

        // I dati salvati rendono la pagina utile subito dopo un riavvio.
        const cached = $storage.get(ITEMS_KEY) || [];
        if (cached.length > 0) {
            $store.set(ITEMS_KEY, cached);
            $store.set(UPDATED_KEY, $storage.get(UPDATED_KEY) || "Cache locale");
        }

        const page = ctx.newWebview({
            slot: "screen",
            fullWidth: true,
            // L'iframe si adatta all'altezza del contenuto (altrimenti resta ~150px).
            autoHeight: true,
            sidebar: {
                label: "Palinsesto AnimeUnity",
                icon: "📅"
            }
        });

        page.setContent(() => renderPage(
            $store.get(ITEMS_KEY) || [],
            $store.get(UPDATED_KEY) || "Mai",
            $store.get(ERROR_KEY) || "",
            $store.get(NOTICE_KEY) || "",
            !!$store.get(REFRESHING_KEY),
            $storage.get(VIEW_KEY) || ($store.get(NOTICE_KEY) ? "all" : "list")
        ));

        // Le viste inviano "open-anime" con l'ID AniList: apriamo la scheda in Seanime.
        const openAnime = (payload: any) => {
            const id = Number(payload?.id);
            if (Number.isFinite(id) && id > 0) {
                ctx.screen.navigateTo("/entry", { id: String(id) });
            }
        };

        page.channel.on("open-anime", openAnime);
        // Tasto "Aggiorna" della pagina.
        page.channel.on("refresh", () => { refreshCalendar(true); });
        // Interruttore "La mia lista"/"Tutte": si salva solo la scelta, senza ridisegnare
        // (la pagina ha già cambiato vista da sola). Vale anche dopo un riavvio.
        page.channel.on("set-view", (payload: any) => {
            $storage.set(VIEW_KEY, payload?.view === "all" ? "all" : "list");
        });

        page.channel.on("selection", (payload: any) => {
            const day = String(payload?.day || "");
            const lang = payload?.language;
            $store.set(SELECTION_KEY, {
                day: day === "tbd" || /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : "",
                language: lang === "ITA" || lang === "SUB" ? lang : "all"
            });
        });

        await refreshCalendar(false);
        ctx.setInterval(() => refreshCalendar(true), 30 * 60 * 1000);
    });
}
