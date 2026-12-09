import assert from "node:assert/strict";
import test from "node:test";
import { sanitizeForImport } from "../src/lib/sanitizeHtml.js";
import { cleanWeixinHtml, extractWeixinContent } from "../src/services/wechat-article-extractor.js";

test("extractWeixinContent and sanitizeForImport preserve WeChat colspan/rowspan tables and strip profile/ad widgets", () => {
  const page = `
    <html><body>
      <div id="js_content" style="visibility: hidden;">
        <p style="-webkit-tap-highlight-color: rgba(0, 0, 0, 0); color: rgb(0, 0, 0);">正常段落保留</p>
        <p style="-webkit-tap-highlight-color: transparent;">透明点击高亮不影响正文</p>
        <table style="width:569px;">
          <caption>数学占比</caption>
          <tbody>
            <tr><td colspan="4" style="border-color:#888888;"><section style="text-align:center;"><span>小学、初中数学知识占比表</span></section></td></tr>
            <tr><td rowspan="2" align="center" valign="middle">数与代数</td><td>74%</td><td>49%</td><td>66%</td></tr>
            <tr><td>4种</td><td>6种</td><td>7种</td></tr>
          </tbody>
        </table>
        <section class="mp_profile_iframe_wrp">
          <span><mp-common-profile data-pluginname="mpprofile" data-nickname="推广账号">公众号名片文案</mp-common-profile></span>
        </section>
        <section class="js_ad_area"><p>底部推广广告</p></section>
        <mpcpc data-pluginname="mpcpc">文内返佣广告</mpcpc>
        <p style="display: none;"><mp-style-type data-value="3"></mp-style-type></p>
      </div>
    </body></html>
  `;

  const extracted = extractWeixinContent(page);
  const sanitized = sanitizeForImport(extracted);

  assert.match(sanitized, /正常段落保留/);
  assert.match(sanitized, /透明点击高亮不影响正文/);
  assert.match(sanitized, /<table\b/);
  assert.match(sanitized, /<caption>数学占比<\/caption>/);
  assert.match(sanitized, /colspan="4"/);
  assert.match(sanitized, /rowspan="2"/);
  assert.match(sanitized, /align="center"/);
  assert.match(sanitized, /valign="middle"/);
  assert.doesNotMatch(sanitized, /mp_profile_iframe_wrp|mp-common-profile|公众号名片文案|底部推广广告|文内返佣广告|mp-style-type/);
});

test("cleanWeixinHtml and sanitizeForImport remove SVG text leakage, hidden watermarks, SVG background watermarks, and zero-width chars without dropping images or ZWJ emoji", () => {
  const raw = [
    `<section style="background-image: url('data:image/svg+xml,%3Csvg%3E%3Ctext%3E水印%3C/text%3E%3C/svg%3E'); color: rgb(34, 34, 34);">`,
    `<p>正\u200B文\u200C内容\uFEFF 👨‍👩‍👧‍👦</p>`,
    `<p>前段<span style="font-size: 0px;">隐形水印A</span><span style="color: transparent;">隐形水印B</span><span style="color: rgba(0, 0, 0, 0);">隐形水印C</span><span style="opacity: 0;">隐形水印D</span>后段</p>`,
    `<div style="width: 0; height: 0; overflow: hidden;">零尺寸盲水印</div>`,
    `<svg xmlns="http://www.w3.org/2000/svg"><style>.w{fill:#ccc}</style><text>SVG版权水印</text></svg>`,
    `<section style="font-size: 0;"><img data-src="https://mmbiz.qpic.cn/test.jpg" alt="配图" /></section>`,
    `</section>`,
  ].join("");

  const cleaned = cleanWeixinHtml(raw);
  const sanitized = sanitizeForImport(cleaned);

  assert.match(sanitized, /正文内容 👨‍👩‍👧‍👦/);
  assert.match(sanitized, /前段后段/);
  assert.match(sanitized, /https:\/\/mmbiz\.qpic\.cn\/test\.jpg/);
  assert.match(sanitized, /color:\s*rgb\(34,\s*34,\s*34\)/);
  assert.doesNotMatch(sanitized, /data:image\/svg\+xml/i);
  assert.doesNotMatch(sanitized, /隐形水印|零尺寸盲水印|SVG版权水印/);
  assert.doesNotMatch(sanitized, /[\u200B\u200C\uFEFF]/);

  // Even calling sanitizeForImport directly on non-WeChat HTML must not leak <svg> text.
  const directSvg = sanitizeForImport(`<p>可见</p><svg><text>SVG内部字</text></svg>`);
  assert.equal(directSvg, "<p>可见</p>");
});
