const HTML_ESCAPES: Record<string, string> = {
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
};
const escapeHtml = (value: string) =>
    value.replace(/[&<>"']/g, (char) => HTML_ESCAPES[char] ?? char);

/** Render only known, exported protocol links, without external assets or scripts. */
export function renderNativeSubscriptionPage(
    links: string[],
    aexvaLink: string,
    showEmptyNotice = true,
): string {
    const items = links
        .filter((link) =>
            /^(?:vless|vmess|trojan|ss|ssconf|hysteria|hysteria2|hy2|mierus|mieru|naive\+https|tuic|socks|socks5):\/\//i.test(
                link,
            ),
        )
        .map((link) => {
            const safe = escapeHtml(link);
            const protocol = escapeHtml(link.split(':', 1)[0].toUpperCase());
            return `<section><h2>${protocol}</h2><a href="${safe}">Открыть в клиенте</a><textarea readonly aria-label="Ссылка ${protocol}">${safe}</textarea></section>`;
        })
        .join('');
    return `<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="referrer" content="no-referrer"><title>AEXVA — Подписка</title><style>body{background:#121019;color:#f5f2ff;font:16px system-ui;margin:0;padding:24px}main{max-width:680px;margin:auto}section{background:#211b30;border:1px solid #392e4e;border-radius:12px;padding:16px;margin:12px 0}h1{font-size:28px}h2{font-size:16px;margin:0 0 12px}a{color:#c4a4ff}textarea{display:block;width:100%;box-sizing:border-box;margin-top:12px;border:1px solid #55476e;border-radius:8px;min-height:84px;background:#161220;color:#f5f2ff;padding:10px;font:12px monospace;overflow-wrap:anywhere}</style></head><body><main><h1>AEXVA</h1><p>Подписка — выберите протокол и скопируйте ссылку в VPN-клиент.</p><section><h2>AEXVA</h2><a href="${escapeHtml(aexvaLink)}">Открыть в приложении AEXVA</a><textarea readonly aria-label="Ссылка AEXVA">${escapeHtml(aexvaLink)}</textarea></section>${items || (showEmptyNotice ? '<p>Нет доступных отдельных протоколов.</p>' : '')}</main></body></html>`;
}
