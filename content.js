/* Reddit Ad Nuke - DOM annihilator (content script)
 *
 * Reddit's ads are FIRST-PARTY: promoted posts arrive inside Reddit's own
 * feed API and get rendered as ordinary post elements. Network blocking
 * alone cannot remove them, so this script:
 *   1. deletes every ad unit already in the DOM (CSS in content.css does
 *      the same, JS is the enforcement layer),
 *   2. watches for ads inserted later (infinite scroll, SPA navigation)
 *      and deletes them within milliseconds,
 *   3. walks into open shadow roots, and tags hosts of CLOSED shadow
 *      roots via a page-world patch so they can be handled,
 *   4. prunes promoted entries out of listing JSON responses before
 *      Reddit renders them (fetch patch injected into the page world),
 *   5. removes Reddit's adblock-detection trap nodes.
 */

(function () {
  'use strict';

  if (window.__redditAdNukeLoaded) return;
  window.__redditAdNukeLoaded = true;

  /* ---------------- selectors ---------------- */

  const AD_SELECTORS = [
    'shreddit-ad-post',
    'shreddit-comments-page-ad',
    'shreddit-dynamic-ad-link',
    'shreddit-post[promoted]',
    'shreddit-post[data-is-promoted="true"]',
    'article[promoted]',
    'div[data-before-content="advertisement"]',
    'div[data-before-content="Werbung"]',
    '.adLinkBar',
    '.promotedlink:not([style^="height: 1px;"])',
    '.promoted',
    '.native-ad-container',
    'iframe[src*="ads.reddit.com"]',
    'iframe[src*="alb.reddit.com"]'
  ];

  const NAG_SELECTORS = [
    '[id^="xpromo-"]',
    '.configured-xpromo',
    '.XPromoBlockingModal',
    'xpromo-new-nsfw-blocking-modal',
    'xpromo-app-selector',
    'shreddit-async-loader[bundlename*="xpromo"]',
    '#uapp-banner',
    '.mobile-web-redirect-bar',
    '#sticky-community-header-open-app-cta',
    'span[data-part="get-app-btn"]',
    'div.prompt:has(slot[name="view-in-app-button"])',
    'faceplate-tracker[noun="static_left_rail_banner"]',
    '.premium-banner-outer',
    '.listingsignupbar',
    '.happening-now-wrap'
  ];

  const TRAP_SELECTORS = ['#adblocktest', '#acceptabletest'];

  const ALL_SELECTORS = AD_SELECTORS.concat(NAG_SELECTORS, TRAP_SELECTORS);

  /* ---------------- helpers ---------------- */

  // Climb from a small marker element (ad label, tracking link) up to the
  // feed item that contains it, then remove the whole item.
  function climbAndRemove(el) {
    let n = el;
    try {
      for (let i = 0; i < 10 && n && n.parentElement; i++) {
        const parent = n.parentElement;
        const tag = (parent.tagName || '').toLowerCase();
        if (/^(shreddit-(ad-post|post|feed|comments-page-ad)|article|li)$/.test(tag)) {
          n = parent;
          break;
        }
        if (parent.matches &&
            parent.matches('[data-faceplate-tracking-context], .promotedlink, .promoted, .native-ad-container')) {
          n = parent;
          break;
        }
        n = parent;
      }
    } catch (e) { /* noop */ }
    try { (n || el).remove(); } catch (e) { try { el.remove(); } catch (e2) {} }
  }

  function isPromotedByAttr(el) {
    try {
      const ctx = el.getAttribute('data-faceplate-tracking-context');
      if (ctx && ctx.indexOf('"promoted":true') !== -1) return true;
      if (el.hasAttribute('promoted')) return true;
      if (el.getAttribute && el.getAttribute('data-is-promoted') === 'true') return true;
    } catch (e) { /* noop */ }
    return false;
  }

  function sweepWithin(root) {
    for (let s = 0; s < ALL_SELECTORS.length; s++) {
      const sel = ALL_SELECTORS[s];
      try {
        const hits = root.querySelectorAll(sel);
        for (let i = 0; i < hits.length; i++) {
          const el = hits[i];
          if (TRAP_SELECTORS.indexOf(sel) !== -1) { el.remove(); continue; }
          climbOrRemove(el, sel);
        }
      } catch (e) { /* noop */ }
    }
    try {
      const tracked = root.querySelectorAll('[data-faceplate-tracking-context]');
      for (let i = 0; i < tracked.length; i++) {
        if (isPromotedByAttr(tracked[i])) climbAndRemove(tracked[i]);
      }
      const albLinks = root.querySelectorAll('a[href*="alb.reddit.com"]');
      for (let i = 0; i < albLinks.length; i++) climbAndRemove(albLinks[i]);
    } catch (e) { /* noop */ }
  }

  // Direct matches = remove node; marker nodes (labels) = climb first.
  function climbOrRemove(el, sel) {
    if (sel === 'div[data-before-content="advertisement"]' ||
        sel === 'div[data-before-content="Werbung"]' ||
        sel === '.adLinkBar') {
      climbAndRemove(el);
    } else {
      try { el.remove(); } catch (e) { /* noop */ }
    }
  }

  function walkShadows(rootEl) {
    try {
      const all = rootEl.querySelectorAll('*');
      for (let i = 0; i < all.length; i++) {
        const el = all[i];
        if (el.shadowRoot) {
          sweepWithin(el.shadowRoot);
          walkShadows(el.shadowRoot);
        }
      }
    } catch (e) { /* noop */ }
  }

  function fullSweep() {
    sweepWithin(document);
    walkShadows(document.documentElement || document);
  }

  /* ---------------- page-world patch ----------------
   * Prototype patches must run in the PAGE world, not the content-script
   * world. Inject an inline script:
   *   - tags hosts that create CLOSED shadow roots (best-effort),
   *   - patches fetch() to strip promoted entries from listing JSON
   *     before Reddit ever renders them.
   * Reddit's CSP allows inline scripts (the page itself ships inline
   * JSON blobs), so this lands. If a future CSP change blocks it,
   * the DOM sweep above still removes everything visible.
   */

  function injectPagePatch() {
    const code = '(function(){' +
      'if(window.__redditAdNukePage)return;window.__redditAdNukePage=1;' +
      'try{var o=Element.prototype.attachShadow;' +
      'Element.prototype.attachShadow=function(){var r=o.apply(this,arguments);' +
      'try{var i=arguments[0];if(i&&i.mode==="closed"&&this.setAttribute){this.setAttribute("data-ran-closed-shadow","1");}}catch(e){}' +
      'return r;};}catch(e){}' +
      'function isAd(o){if(!o||typeof o!=="object")return false;' +
      'if(o.promoted===true)return true;' +
      'var d=o.data;if(d){if(d.promoted===true)return true;' +
      'if(d.adserver_click_url||d.adserver_domain||d.third_party_tracking||d.promoted_by||d.advertising_category)return true;}' +
      'if(o.__typename&&/(^|[^a-z])(Ad|Promoted)([^a-z]|$)/i.test(o.__typename))return true;' +
      'return false;}' +
      'function prune(x,depth){if(depth>10||x===null||typeof x!=="object")return x;' +
      'if(Array.isArray(x)){var a=[];for(var i=0;i<x.length;i++){if(isAd(x[i]))continue;a.push(prune(x[i],depth+1));}return a;}' +
      'var out={};var ks=Object.keys(x);for(var j=0;j<ks.length;j++){out[ks[j]]=prune(x[ks[j]],depth+1);}return out;}' +
      'function isListingUrl(u){return /reddit\\.com|redditmedia\\.com/.test(u)&&' +
      '/listing|frontpage|feed|topposts|best\\/|hot\\/|api\\/v1\\/|desktopapi|svc\\//.test(u);}' +
      'try{var f=window.fetch;' +
      'window.fetch=function(){var args=arguments;return f.apply(this,args).then(function(res){' +
      'try{var u=(typeof args[0]==="string"?args[0]:(args[0]&&args[0].url))||"";' +
      'if(isListingUrl(u)){var ct=res.headers&&res.headers.get?res.headers.get("content-type")||"":"";' +
      'if(ct.indexOf("json")!==-1){return res.clone().text().then(function(txt){' +
      'try{var pr=JSON.stringify(prune(JSON.parse(txt),0));' +
      'if(pr.length<txt.length){return new Response(pr,{status:res.status,statusText:res.statusText,headers:res.headers});}}catch(e){}' +
      'return res;});}}}catch(e){}return res;});};}catch(e){}' +
    '})();';
    try {
      const s = document.createElement('script');
      s.textContent = code;
      (document.head || document.documentElement).appendChild(s);
      s.remove();
    } catch (e) { /* CSP changed - DOM sweep still active */ }
  }

  /* ---------------- mutation watching ---------------- */

  let scheduled = false;

  function scheduleSweep() {
    if (scheduled) return;
    scheduled = true;
    const run = function () {
      scheduled = false;
      try { fullSweep(); } catch (e) { /* noop */ }
    };
    if (typeof window.requestAnimationFrame === 'function') {
      window.requestAnimationFrame(run);
    } else {
      setTimeout(run, 150);
    }
  }

  function startObserver() {
    const mo = new MutationObserver(function (muts) {
      for (let i = 0; i < muts.length; i++) {
        if (muts[i].addedNodes && muts[i].addedNodes.length) {
          scheduleSweep();
          return;
        }
      }
    });
    mo.observe(document.documentElement || document, {
      childList: true,
      subtree: true
    });
  }

  /* ---------------- boot ---------------- */

  injectPagePatch();
  try { fullSweep(); } catch (e) { /* noop */ }
  startObserver();
  document.addEventListener('DOMContentLoaded', function () {
    try { fullSweep(); } catch (e) { /* noop */ }
  });
  window.addEventListener('load', function () {
    try { fullSweep(); } catch (e) { /* noop */ }
  });
})();
