'use strict';
/*
 * Plain text of a saved page, for full-text search later. Taken from the MHTML's main HTML part:
 * scripts, styles, SVG, templates, navigation and footers are dropped, block elements become line
 * breaks, entities are decoded, whitespace is collapsed and repeated lines are removed.
 */
const { parseMhtml } = require('./mhtml');
const { decodeEntities } = require('./meta');

const MAX_TEXT = 1_000_000;   // characters kept per page

const DROP = ['script', 'style', 'noscript', 'template', 'svg', 'math', 'iframe', 'object', 'canvas',
  'head', 'nav', 'footer', 'select', 'button'];
const BLOCK = 'address|article|aside|blockquote|br|dd|details|dialog|div|dl|dt|fieldset|figcaption|figure|form|'
  + 'h[1-6]|header|hr|li|main|ol|p|pre|section|summary|table|tbody|td|th|thead|tfoot|tr|ul|yt-formatted-string';

function htmlToText(html, max = MAX_TEXT) {
  let s = String(html);
  s = s.replace(/<!--[\s\S]*?-->/g, ' ');
  for (const tag of DROP) s = s.replace(new RegExp(`<${tag}\\b[\\s\\S]*?</${tag}\\s*>`, 'gi'), ' ');
  s = s.replace(new RegExp(`</?(?:${BLOCK})\\b[^>]*>`, 'gi'), '\n');
  s = s.replace(/<[^>]*>/g, ' ');
  s = decodeEntities(s).replace(/ /g, ' ');
  const lines = [];
  for (const raw of s.split('\n')) {
    const line = raw.replace(/[ \t\r\f\v]+/g, ' ').trim();
    if (line && line !== lines[lines.length - 1]) lines.push(line);
  }
  return lines.join('\n').slice(0, max);
}

// Text of a parsed or raw MHTML archive ('' when it has no readable HTML).
function mhtmlText(mhOrBuf) {
  const mh = Buffer.isBuffer(mhOrBuf) ? parseMhtml(mhOrBuf) : mhOrBuf;
  const root = mh.parts[mh.root];
  if (!root || !/html/i.test(root.type || '')) return '';
  let html;
  try { html = new TextDecoder(root.charset || 'utf-8').decode(root.body); } catch (e) { html = root.body.toString('utf8'); }
  return htmlToText(html);
}

module.exports = { htmlToText, mhtmlText, MAX_TEXT };
