const HTML_ESCAPES: Record<string, string> = {
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
};
const escapeHtml = (value: string) =>
    value.replace(/[&<>"']/g, (char) => HTML_ESCAPES[char] ?? char);

interface SubscriptionPageDetails {
    username: string;
    expiresAt: Date;
    trafficUsed: string;
    trafficLimit: string;
    trafficUsedBytes: string;
    trafficLimitBytes: string;
    userStatus: string;
    canConnect: boolean;
}

const protocolName = (scheme: string) => {
    if (scheme === 'mierus' || scheme === 'mieru') return 'MIERU';
    if (scheme === 'naive+https') return 'NAIVE+HTTPS';
    if (scheme === 'naive+quic') return 'NAIVE+QUIC';
    return scheme.toUpperCase();
};

/** Render only authorized links, without external assets or scripts. */
export function renderNativeSubscriptionPage(
    links: string[],
    aexvaLink: string,
    showEmptyNotice = true,
    details?: SubscriptionPageDetails,
    nativeSubscriptionUrl?: string,
): string {
    const canConnect = details?.canConnect ?? true;
    const items = (canConnect ? [...new Set(links)] : [])
        .filter((link) =>
            /^(?:vless|vmess|trojan|ss|ssconf|hysteria|hysteria2|hy2|mierus|mieru|naive\+https|naive\+quic|tuic|socks|socks5):\/\//i.test(
                link,
            ),
        )
        .map((link) => {
            const safe = escapeHtml(link);
            const scheme = link.split(':', 1)[0].toLowerCase();
            const protocol = escapeHtml(protocolName(scheme));
            return `<article class="key"><div class="key-head"><strong>${protocol}</strong><a class="small" href="${safe}">Открыть</a></div><textarea readonly aria-label="Ссылка ${escapeHtml(scheme.toUpperCase())}" rows="2" spellcheck="false">${safe}</textarea></article>`;
        })
        .join('');
    let summary = '';
    if (details) {
        const unlimited = details.trafficLimitBytes === '0';
        const expiry = new Intl.DateTimeFormat('ru-RU', {
            day: 'numeric',
            month: 'long',
            year: 'numeric',
            timeZone: 'Europe/Moscow',
        }).format(details.expiresAt);
        const status = canConnect ? 'Активна' : 'Недоступна';
        summary = `<section class="summary"><div class="summary-top"><div><p class="muted">Ваша подписка</p><h1>${escapeHtml(details.username)}</h1></div><span class="status ${canConnect ? 'active' : ''}">${status}</span></div><div class="metrics"><div><span>Действует до (МСК)</span><strong>${escapeHtml(expiry)}</strong></div><div><span>Использовано</span><strong>${escapeHtml(details.trafficUsed)} <small>/ ${unlimited ? '∞' : escapeHtml(details.trafficLimit)}</small></strong></div></div></section>`;
    }
    const app = canConnect
        ? `<section class="connect"><div class="app-icon" aria-hidden="true">A</div><div><p class="muted">Основной способ подключения</p><h2>Приложение AEXVA</h2><p>Импортируйте подписку в приложение или скопируйте ссылку вручную.</p></div><a class="primary" href="${escapeHtml(aexvaLink)}">Открыть AEXVA <span aria-hidden="true">↗</span></a><textarea readonly aria-label="Ссылка AEXVA" rows="2" spellcheck="false">${escapeHtml(aexvaLink)}</textarea></section>`
        : '<section class="connect"><h2>Подключение недоступно</h2><p>Проверьте срок действия, статус и остаток трафика. Для возобновления доступа обратитесь в поддержку.</p></section>';
    const unified =
        canConnect && nativeSubscriptionUrl?.startsWith('https://')
            ? `<div class="key"><strong>Единая ссылка подписки</strong><p class="muted">Скопируйте ссылку в Karing, Shadowrocket или другой совместимый клиент.</p><textarea readonly aria-label="Единая ссылка подписки" rows="2" spellcheck="false">${escapeHtml(nativeSubscriptionUrl)}</textarea></div>`
            : '';
    const native =
        items || unified
            ? `<section class="native"><h2>Другие VPN-клиенты</h2>${unified}${items ? '<p class="muted">Отдельные протоколы. Для копирования нажмите и удерживайте поле ссылки.</p>' : ''}${items}</section>`
            : canConnect && showEmptyNotice
              ? '<p class="muted notice">Нет доступных отдельных протоколов.</p>'
              : '';
    return `<!doctype html>
<html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="referrer" content="no-referrer"><meta name="robots" content="noindex,nofollow"><meta name="color-scheme" content="dark"><title>AEXVA — Подписка</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#0d0e16;color:#f8f6ff;font:15px/1.5 system-ui,-apple-system,BlinkMacSystemFont,sans-serif;min-height:100vh}main{max-width:640px;margin:auto;padding:28px 20px 52px}header{display:flex;align-items:center;gap:12px;margin:6px 0 32px}.brand{font-size:23px;font-weight:850;letter-spacing:.24em}.mark,.app-icon{display:grid;place-items:center;background:linear-gradient(145deg,#c8a9ff,#7957dd);color:#140c25;font-weight:900;border-radius:13px;width:40px;height:40px;font-size:23px}.muted{color:#aaa7bc}header .muted{margin-left:auto;font-size:12px}section{border:1px solid #2c293d;background:#171824;border-radius:22px;padding:22px;margin:0 0 16px}.summary{background:radial-gradient(ellipse at 100% 0%,#30244c 0%,#1b1b2b 60%)}.summary-top,.key-head{display:flex;align-items:center;justify-content:space-between;gap:12px}.summary-top>div{min-width:0}p,h1,h2{margin:0}h1{font-size:25px;overflow-wrap:anywhere;margin-top:3px}h2{font-size:20px;letter-spacing:-.02em}p{margin-top:7px}.summary-top p{margin:0}.status{border:1px solid #5b4863;background:#32253f;color:#ffd2e8;border-radius:100px;padding:6px 11px;font-size:12px;font-weight:700;white-space:nowrap}.status.active{color:#9df2c7;border-color:#295441;background:#18392d}.metrics{display:grid;grid-template-columns:1fr 1fr;gap:16px;border-top:1px solid #3b354b;margin-top:22px;padding-top:18px}.metrics span{display:block;color:#aaa7bc;font-size:12px}.metrics strong{display:block;margin-top:5px;font-size:17px;overflow-wrap:anywhere}.metrics small{font-weight:500;color:#b1adc3}.connect{display:grid;grid-template-columns:46px minmax(0,1fr);gap:14px}.connect .app-icon{width:46px;height:46px}.connect p{color:#b4b1c6}.connect .muted{font-size:12px;margin:0}.connect>a,.connect>textarea{grid-column:1/-1}.connect>h2,.connect>p{grid-column:1/-1}a{color:#d8c6ff;text-decoration:none}.primary{padding:14px 18px;display:flex;justify-content:space-between;align-items:center;background:#b49aff;color:#171025;border-radius:13px;font-weight:750}.small{padding:7px 12px;border:1px solid #51466a;border-radius:10px;font-size:13px;font-weight:650}.native>p{font-size:13px;margin:4px 0 16px}.key{padding:14px;background:#11121c;border:1px solid #333145;border-radius:14px;margin-top:10px}.key strong{font-size:14px}.key textarea{margin-top:10px}textarea{width:100%;display:block;border:1px solid #3a374d;background:#10111a;border-radius:10px;color:#c5c1d5;padding:11px;font:12px/1.5 ui-monospace,monospace;resize:vertical;min-height:56px;white-space:pre-wrap;overflow-wrap:anywhere}a:focus-visible,textarea:focus-visible{outline:2px solid #d5bdff;outline-offset:3px}.notice{padding:0 8px}footer{color:#878397;text-align:center;font-size:12px;padding:8px 0}@media(max-width:370px){main{padding:20px 12px}section{padding:16px}.metrics{gap:9px}.brand{font-size:19px}}
</style></head><body><main><header><span class="mark" aria-hidden="true">A</span><span class="brand">AEXVA</span><span class="muted">Подписка</span></header>${summary}${app}${native}<footer>Не передавайте ссылку на подписку другим людям.</footer></main></body></html>`;
}
