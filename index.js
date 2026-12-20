'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const allowedId = /^[a-z0-9]{3}\/[a-z0-9]{21}\.(?:png|jpe?g)$/i;
const sourceDir = '/data/file/hydro';
const cacheDir = path.join(__dirname, 'build');

function supportsPreview(headers) {
    // Service workers can forward an image request as destination "empty".
    const dest = headers['sec-fetch-dest'] || '';
    if (!['image', 'empty', ''].includes(dest) || headers.range) return false;
    const accept = String(headers.accept || '').trim().toLowerCase();
    if (!accept.startsWith('image/') || accept.includes('text/html') || accept.includes('application/json')) return false;
    return accept.split(',').some(token => {
        const [type, ...params] = token.split(';').map(t => t.trim());
        if (type !== 'image/webp') return false;
        const q = params.find(v => /^q\s*=/.test(v));
        return !q || Number(q.split('=')[1]) > 0;
    });
}

function readCache(dir) {
    const active = new Map();
    const index = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
    for (const [id, item] of Object.entries(index)) {
        if (!allowedId.test(id) || !/^[a-f0-9]{64}$/.test(item.v)) continue;
        try {
            const file = path.join(dir, item.v + '.webp');
            if (item.size > 1400000 || fs.statSync(file).size !== item.size || item.size >= item.bytes) continue;
            const buf = fs.readFileSync(file);
            if (buf.toString('ascii', 8, 12) !== 'WEBP') continue;
            if (crypto.createHash('sha256').update(buf).digest('hex') !== item.v) continue;
            active.set(id, { buf, mtime: item.mtime, bytes: item.bytes });
        } catch { /* Missing preview: use the original. */ }
    }
    return active;
}

function variantHeaders(h, ttl) {
    h.context.vary('Accept');
    h.context.vary('Sec-Fetch-Dest');
    h.context.vary('Range');
    if (ttl > 0) h.response.addHeader('Cache-Control', 'private, max-age=' + ttl + ', must-revalidate');
}

function install(ctx, entries, directory) {
    // Hydro still resolves the user file, logs access and issues the signed redirect.
    ctx.on('handler/after/FSDownload#get', (h) => {
        try {
            const redirect = h.response.redirect;
            if (!redirect || h.request.json) return;
            const u = new URL(redirect, 'https://localhost');
            if (u.pathname !== '/fs/storage' && u.pathname !== '/storage') return;
            if (!entries.has(u.searchParams.get('target'))) return;
            const ttl = Math.floor((Number(u.searchParams.get('expire')) - Date.now()) / 1000) - 5;
            variantHeaders(h, supportsPreview(h.request.headers) ? Math.min(90, ttl) : 0);
        } catch { /* Leave Hydro's redirect intact. */ }
    });
    // This hook runs only after Hydro has checked expiry and signature and opened the source.
    ctx.on('handler/after/Storage#get', async (h) => {
        try {
            const id = h.request.query?.target;
            const item = entries.get(id);
            const original = h.response.body;
            if (!item || h.request.json || !(original instanceof fs.ReadStream)) return;
            if (original.path !== path.join(directory, id)) return;
            variantHeaders(h, 0);
            if (!supportsPreview(h.request.headers)) return;
            const source = await fs.promises.stat(original.path);
            const ttl = Math.floor((Number(h.request.query.expire) - Date.now()) / 1000) - 1;
            if (!Number.isFinite(ttl) || ttl <= 0 || source.size !== item.bytes || source.mtimeMs !== item.mtime) return;
            variantHeaders(h, Math.min(300, ttl));
            h.response.type = 'image/webp';
            h.response.disposition = null;
            h.response.body = item.buf;
            original.destroy();
        } catch { /* No variant when metadata or cache is unavailable. */ }
    });
}

function apply(ctx) {
    try {
        const entries = readCache(cacheDir);
        install(ctx, entries, sourceDir);
        console.info('[bcf-profile-preview] loaded', entries.size, 'previews');
    } catch {
        console.warn('[bcf-profile-preview] no usable cache, serving originals');
    }
}
module.exports = { apply, supportsPreview, install, readCache };
