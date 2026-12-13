import { chromium } from 'playwright';
import { mkdir, readFile } from 'node:fs/promises';

const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1200, height: 630 } });
  const font = await readFile('node_modules/geist/dist/fonts/geist-sans/Geist-Regular.woff2');
  const bold = await readFile('node_modules/geist/dist/fonts/geist-sans/Geist-Bold.woff2');
  await page.setContent([
    '<style>',
    '@font-face{font-family:Geist;src:url(data:font/woff2;base64,' + font.toString('base64') + ')}',
    '@font-face{font-family:Geist;src:url(data:font/woff2;base64,' + bold.toString('base64') + ');font-weight:700}',
    '*{box-sizing:border-box}body{margin:0;color:#f7f8ff;font-family:Geist,sans-serif;background:#08090e}',
    'main{height:630px;padding:72px 78px;border:1px solid #282a36;background:radial-gradient(ellipse at 81% 50%,#211a3d,transparent 55%),repeating-linear-gradient(90deg,#a6a5cd12 0 1px,transparent 1px 32px),repeating-linear-gradient(0deg,#a6a5cd12 0 1px,transparent 1px 32px)}',
    'header{font-weight:700;font-size:30px;letter-spacing:-.05em}small{color:#a6a5cd;font-size:13px;text-transform:uppercase;letter-spacing:.23em}',
    'article{margin-top:85px}h1{font-size:81px;line-height:.98;letter-spacing:-.08em;margin:23px 0}h1 span{color:#aeb8ff}',
    'p{color:#9da0b3;font-size:21px}svg{position:absolute;right:61px;top:158px;width:407px;height:389px}',
    '</style><main><header>⬡ ModelMesh<span style="color:#b5a9ff">.</span></header>',
    '<article><small>Local alpha · 0.1.0-alpha.1</small><h1>One prompt.<br><span>Multiple minds.</span></h1><p>Intelligently routed. Locally coordinated.</p></article>',
    '<svg viewBox="0 0 400 380" fill="none" aria-hidden="true">',
    '<path d="M200 12v40m0 161v46m0 0H71q-15 0-15 15v19m144-34h129q15 0 15 15v19" stroke="#8273d5" stroke-width="2" stroke-dasharray="5 8"/>',
    '<circle cx="200" cy="132" r="85" stroke="#6351a4" stroke-width="2"/><circle cx="200" cy="132" r="65" stroke="#a195ff" stroke-width="2.5" fill="#1c1937"/>',
    '<path d="m200 93 34 20v39l-34 20-34-20v-39zM200 93v79m-34-59 68 39m0-39-68 39" stroke="#ad9bff" stroke-width="2.5"/>',
    '<g fill="#c0b3ff"><circle cx="200" cy="132" r="7"/><circle cx="200" cy="93" r="4"/><circle cx="234" cy="113" r="4"/><circle cx="166" cy="152" r="4"/></g>',
    '<rect x="10" y="293" width="110" height="52" rx="7" fill="#10231e" stroke="#315b4a"/><rect x="280" y="293" width="110" height="52" rx="7" fill="#271c17" stroke="#684734"/>',
    '<text x="65" y="325" fill="#d2f3e5" text-anchor="middle" font-family="Geist,sans-serif" font-size="15">Codex</text>',
    '<text x="335" y="325" fill="#ffe2d0" text-anchor="middle" font-family="Geist,sans-serif" font-size="15">Claude Code</text></svg></main>',
  ].join(''));
  await page.evaluate(() => document.fonts.ready);
  await mkdir('public', { recursive: true });
  await page.screenshot({ path: 'public/share.png' });
} finally {
  await browser.close();
}
