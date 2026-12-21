class Provider {
    getSettings() {
        return { supportsMultiLanguage: false, supportsMultiScanlator: false }
    }

    headers() {
        return { Referer: "https://www.mangaworld.me/" }
    }

    async html(path) {
        const response = await fetch("https://www.mangaworld.me" + path, {
            headers: this.headers(), timeout: 25
        })
        if (response.status !== 200) throw new Error("MangaWorld HTTP " + response.status)
        return await response.text()
    }

    decode(value) {
        return value.replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
            .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&").trim()
    }

    async search(opts) {
        const query = opts.query.trim()
        if (!query) return []
        const html = await this.html("/archive?keyword=" + encodeURIComponent(query))
        const results = []
        const cards = /<a class="card-cover" href="(?:https:\/\/www\.mangaworld\.me)?\/manga\/(\d+\/[^"/?#]+)"[^>]*title="([^"]+)"[^>]*>\s*<img[^>]*src="([^"]+)"/g
        let match
        while ((match = cards.exec(html))) {
            results.push({ id: match[1], title: this.decode(match[2]),
                image: this.decode(match[3]), imageHeaders: this.headers() })
        }
        if (!results.length && !html.includes("MangaWorld")) throw new Error("Archivio MangaWorld non disponibile")
        return results
    }

    async findChapters(id) {
        if (!/^\d+\/[^/?#]+$/.test(id)) throw new Error("Serie non valida")
        const html = await this.html("/manga/" + id)
        const chapters = []
        const links = /<a class="ch" href="(?:https:\/\/www\.mangaworld\.me)?\/manga\/([^"]+\/read\/[a-z0-9]+)"[^>]*>[^]*?class="ch-name">([^<]+)</gi
        let match
        while ((match = links.exec(html))) {
            const title = this.decode(match[2])
            const number = title.match(/\d+(?:[.,]\d+)?/)
            chapters.push({ id: match[1], url: this.headers().Referer + "manga/" + match[1],
                title, chapter: number ? String(Number(number[0].replace(",", "."))) : title,
                language: "it", index: 0 })
        }
        if (!chapters.length) throw new Error("Nessun capitolo disponibile su MangaWorld")
        chapters.reverse().forEach((chapter, i) => { chapter.index = i })
        return chapters
    }

    async findChapterPages(id) {
        if (!/^\d+\/[^/?#]+\/read\/[a-z0-9]+$/i.test(id)) throw new Error("Capitolo non valido")
        const html = await this.html("/manga/" + id)
        const pages = []
        const images = /<img[^>]*class="reader-page"[^>]*src="(https:\/\/[^"]+)"/g
        let match
        while ((match = images.exec(html))) {
            pages.push({ url: this.decode(match[1]), index: pages.length, headers: this.headers() })
        }
        if (!pages.length) throw new Error("Immagini del capitolo non disponibili")
        return pages
    }
}
