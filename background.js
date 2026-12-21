/* Reddit Ad Nuke - network-layer blocker (background page)
 * Cancels every request to Reddit's ad-serving / beacon / telemetry hosts.
 * Deliberate exception: ads.reddit.com/ads.js (script) is ALLOWED through,
 * mirroring uBlock Origin's approach - blocking that one file triggers
 * Reddit's anti-adblock nag flow. The ad DOM is destroyed by content.js
 * regardless, so nothing is ever shown.
 */

(function () {
  'use strict';

  // Hosts that exist ONLY to serve ads, ad beacons and marketing telemetry.
  const TARGET_PATTERNS = [
    '*://ads.reddit.com/*',
    '*://alb.reddit.com/*',
    '*://pi.reddit.com/*',
    '*://pixel-config.reddit.com/*',
    '*://events.redditmedia.com/*',
    '*://events.reddit.com/*',
    '*://*.redditstatic.com/ads/*',
    '*://*.redditstatic.com/shreddit/*/xpromo-*'
  ];

  // ads.reddit.com/ads.js - Reddit's "is adblock present" script.
  // Letting it load keeps Reddit's detection quiet while we remove the ads.
  const ALLOW_RULES = [
    { re: /^https?:\/\/ads\.reddit\.com\/ads\.js(\?|$)/, type: 'script' }
  ];

  function shouldCancel(details) {
    for (const rule of ALLOW_RULES) {
      if (rule.re.test(details.url) && (!rule.type || rule.type === details.type)) {
        return false;
      }
    }
    return true;
  }

  try {
    chrome.webRequest.onBeforeRequest.addListener(
      function (details) {
        if (shouldCancel(details)) {
          return { cancel: true };
        }
        return {};
      },
      { urls: TARGET_PATTERNS },
      ['blocking']
    );
  } catch (e) {
    // If webRequest blocking is unavailable in this browser build,
    // content.js (CSS + DOM sweep) still removes all visible ads.
    console.warn('[Reddit Ad Nuke] network blocking unavailable:', e);
  }
})();
