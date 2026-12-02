import {describe,it,expect} from 'vitest';
import {telegramHtml,escapeTelegramHtml} from '../apps/controller/src/telegram-format.js';
import {kidsVoice} from '../apps/controller/src/kids.js';
describe('Telegram HTML presentation',()=>{
 it('renders the reported model Markdown without visible formatting stars',()=>{
  const input='Hello! **Status & Bukti:**\n* **Script ID:** `bot-login`\n* **Hasil:** sukses';
  const html=telegramHtml(kidsVoice(input));expect(html).toContain('Dad, <b>Status &amp; Bukti:</b>');expect(html).toContain('• <b>Script ID:</b> <code>bot-login</code>');expect(html).not.toContain('*');
 });
 it('escapes untrusted HTML and preserves code, regex, and command text literally',()=>{
  const html=telegramHtml('**`api`**\n```js\nconst pattern = /a*b/; // <x> & y\n```\n<a href="https://bad.example">open</a>');
  expect(html).toContain('<code>api</code>');expect(html).not.toContain('<b><code>');expect(html).toContain('<pre>const pattern = /a*b/; // &lt;x&gt; &amp; y\n</pre>');expect(html).not.toContain('<a ');expect(html).toContain('&lt;a href=&quot;');
  expect(escapeTelegramHtml('a < b && b > c')).toBe('a &lt; b &amp;&amp; b &gt; c');
 });
 it('bounds text before rendering without cutting tags or leaving code blocks open',()=>{
  const html=telegramHtml('```js\n'+('<&😀'.repeat(2000)));expect(html).toMatch(/^<pre>/);expect(html).toMatch(/<\/pre>$/);expect(html).toContain('Lanjutan tersedia di Detail.');expect(html).not.toContain('\uFFFD');
 });
 it('keeps Kids/Dad voice in model prose without changing quoted source or URLs',()=>{
  const result=kidsVoice('Hello! Saya belum yakin. Apakah Anda mau mencoba `const Anda = "saya"`? https://example.test/Anda');
  expect(result).toBe('Dad, Kids belum yakin. Apakah Dad mau mencoba `const Anda = "saya"`? https://example.test/Anda');expect(result).not.toContain('Already checked');
 });
});
