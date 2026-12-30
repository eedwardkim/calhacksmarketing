import type { DeviceClass, TrafficClass } from '@waggle/contracts';
import { describe, expect, it } from 'vitest';
import { createTrafficClassifierPort } from './index';

const { classify } = createTrafficClassifierPort();

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko)';
const IPHONE_SAFARI = `${IPHONE} Version/17.5 Mobile/15E148 Safari/604.1`;
const WINDOWS_CHROME = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36';
const ANDROID_WEBVIEW =
  'Mozilla/5.0 (Linux; Android 14; SM-S918U Build/UP1A.231005.007; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/125.0.6422.113 Mobile Safari/537.36';

function get(userAgent: string | null, headers: Record<string, string | undefined> = {}) {
  return classify({ method: 'GET', userAgent, headers });
}

describe('browsers used by people', () => {
  it.each<[string, DeviceClass, string]>([
    ['Safari on iPhone', 'mobile', IPHONE_SAFARI],
    ['Chrome on iPhone', 'mobile', `${IPHONE} CriOS/125.0.6422.80 Mobile/15E148 Safari/604.1`],
    ['Chrome on Android', 'mobile', 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Mobile Safari/537.36'],
    ['Firefox on Android', 'mobile', 'Mozilla/5.0 (Android 14; Mobile; rv:126.0) Gecko/126.0 Firefox/126.0'],
    ['a Cubot phone', 'mobile', 'Mozilla/5.0 (Linux; Android 11; CUBOT NOTE 20) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36'],
    ['a Cubot phone with a model suffix', 'mobile', 'Mozilla/5.0 (Linux; Android 9; CUBOT_X19) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/99.0.4844.88 Mobile Safari/537.36'],
    ['Opera Mini', 'mobile', 'Opera/9.80 (J2ME/MIDP; Opera Mini/7.1.32052/29.3709; U; en) Presto/2.8.119 Version/11.10'],
    ['Safari on iPad', 'tablet', 'Mozilla/5.0 (iPad; CPU OS 16_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.6 Mobile/15E148 Safari/604.1'],
    ['Chrome on an Android tablet', 'tablet', 'Mozilla/5.0 (Linux; Android 13; SM-X906C) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36'],
    ['Firefox on an Android tablet', 'tablet', 'Mozilla/5.0 (Android 13; Tablet; rv:126.0) Gecko/126.0 Firefox/126.0'],
    ['Chrome on Windows', 'desktop', WINDOWS_CHROME],
    ['Edge on Windows', 'desktop', `${WINDOWS_CHROME} Edg/125.0.0.0`],
    ['Internet Explorer 11', 'desktop', 'Mozilla/5.0 (Windows NT 10.0; WOW64; Trident/7.0; Tablet PC 2.0; rv:11.0) like Gecko'],
    ['Safari on macOS', 'desktop', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15'],
    ['Firefox on Linux', 'desktop', 'Mozilla/5.0 (X11; Linux x86_64; rv:126.0) Gecko/20100101 Firefox/126.0'],
    ['Chrome on ChromeOS', 'desktop', 'Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36'],
    ['a television', 'unknown', 'Mozilla/5.0 (Web0S; Linux/SmartTV) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/94.0.4606.128 Safari/537.36'],
  ])('%s is human on %s', (_name, deviceClass, userAgent) => {
    expect(get(userAgent)).toEqual({ isPrefetch: false, trafficClass: 'human', deviceClass });
  });
});

describe('in-app browsers', () => {
  it.each([
    ['Instagram on iOS', `${IPHONE} Mobile/15E148 Instagram 334.0.4.32.98 (iPhone14,5; iOS 17_5; en_US; en; scale=3.00; 1170x2532; 604797759)`],
    ['Instagram on Android', `${ANDROID_WEBVIEW} Instagram 332.0.0.38.90 Android (34/14; 450dpi; 1080x2125; samsung; SM-S918U)`],
    ['Threads', `${IPHONE} Mobile/15E148 Barcelona 289.0.0.77.109 (iPhone14,5; iOS 17_5; en_US)`],
    ['Facebook on iOS', `${IPHONE} Mobile/21F79 [FBAN/FBIOS;FBAV/466.0.0.37.97;FBBV/603178137;FBDV/iPhone14,5;FBMD/iPhone;FBSN/iOS;FBSV/17.5]`],
    ['Facebook on Android', `${ANDROID_WEBVIEW} [FB_IAB/FB4A;FBAV/466.0.0.49.109;]`],
    ['LinkedIn', `${IPHONE} Mobile/15E148 [LinkedInApp]/9.29.8962`],
    ['X on iOS', `${IPHONE} Mobile/15E148 Twitter for iPhone/10.42`],
    ['TikTok', `${IPHONE} Mobile/15E148 musical_ly_34.9.0 JsSdk/2.0 NetType/WIFI Channel/App Store BytedanceWebview/d8a21c6`],
    ['Snapchat', `${IPHONE} Version/17.5 Mobile/15E148 Safari/604.1 Snapchat/12.89.0.42 (like Safari/8618.2.12.10.9, panda)`],
    ['Pinterest', `${IPHONE} Mobile/15E148 [Pinterest/iOS]`],
    ['LINE', `${IPHONE} Mobile/15E148 Safari Line/14.8.0`],
    ['KakaoTalk', `${ANDROID_WEBVIEW} KAKAOTALK 10.8.3`],
    ['WeChat', `${IPHONE} Mobile/15E148 MicroMessenger/8.0.49(0x18003137) NetType/WIFI Language/en`],
    ['the Google app', `${IPHONE} GSA/317.0.634488990 Mobile/15E148 Safari/604.1`],
    ['an unnamed Android app', ANDROID_WEBVIEW],
    ['an unnamed iOS app', `${IPHONE} Mobile/15E148`],
    ['Instagram on iPad', 'Mozilla/5.0 (iPad; CPU OS 16_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 334.0.4.32.98 (iPad13,8)'],
  ])('%s is a person in a webview, not a bot', (_name, userAgent) => {
    expect(get(userAgent)).toEqual({ isPrefetch: false, trafficClass: 'human', deviceClass: 'webview' });
  });
});

describe('link unfurlers', () => {
  it.each([
    'facebookexternalhit/1.1 (+https://unfurl.example/uatext)',
    'facebookexternalhit/1.1;kakaotalk-scrap/1.0;',
    'Twitterbot/1.0',
    'Slackbot-LinkExpanding 1.0 (+https://unfurl.example/robots)',
    'Slack-ImgProxy (+https://unfurl.example/robots)',
    'LinkedInBot/1.0 (compatible; Mozilla/5.0; Apache-HttpClient +https://unfurl.example)',
    'Mozilla/5.0 (compatible; Discordbot/2.0; +https://unfurl.example)',
    'TelegramBot (like TwitterBot)',
    'WhatsApp/2.23.20.0 A',
    'Mozilla/5.0 (Windows NT 6.1; WOW64) SkypeUriPreview Preview/0.5',
    'Pinterest/0.2 (+https://unfurl.example/bot)',
    'Mozilla/5.0 (compatible; redditbot/1.0; +https://unfurl.example/feedback)',
    'Mastodon/4.2.8 (http.rb/5.1.1; +https://social.example/)',
    'Mozilla/5.0 (compatible; Embedly/0.2; +https://unfurl.example/)',
    // Messages on Apple devices fetches previews from the phone itself, under this name.
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_11_1) AppleWebKit/601.2.4 (KHTML, like Gecko) Version/9.0.1 Safari/601.2.4 facebookexternalhit/1.1 Facebot Twitterbot/1.0',
  ])('%s is a preview', (userAgent) => {
    expect(get(userAgent)).toMatchObject({ isPrefetch: false, trafficClass: 'preview' });
  });
});

describe('bots', () => {
  it.each([
    'Mozilla/5.0 (compatible; Googlebot/2.1; +https://crawler.example/bot)',
    'Mozilla/5.0 (Linux; Android 6.0.1; Nexus 5X Build/MMB29P) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.6422.112 Mobile Safari/537.36 (compatible; Googlebot/2.1; +https://crawler.example/bot)',
    'AdsBot-Google (+https://crawler.example/adsbot)',
    'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; bingbot/2.0; +https://crawler.example/bingbot) Chrome/116.0.1938.76 Safari/537.36',
    'Mozilla/5.0 (compatible; Baiduspider/2.0; +https://crawler.example/spider)',
    'Mozilla/5.0 (compatible; Yahoo! Slurp; https://crawler.example/slurp)',
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_5) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/13.1.1 Safari/605.1.15 (Applebot/0.1; +https://crawler.example/applebot)',
    'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; GPTBot/1.1; +https://crawler.example/gptbot)',
    'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/125.0.0.0 Safari/537.36',
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36 Chrome-Lighthouse',
    'Mozilla/5.0+(compatible; UptimeRobot/2.0; https://monitor.example/)',
    'Pingdom_bot_version_1.4_(https://monitor.example/)',
    'curl/8.5.0',
    'Wget/1.21.4',
    'python-requests/2.32.3',
    'Python/3.12 aiohttp/3.9.5',
    'Go-http-client/2.0',
    'okhttp/4.12.0',
    'Java/17.0.11',
    'node-fetch/1.0 (+https://library.example/)',
    'axios/1.7.2',
    'PostmanRuntime/7.39.0',
    'Dalvik/2.1.0 (Linux; U; Android 14; Pixel 8 Build/AP1A.240505.004)',
    'NewsReader/42 CFNetwork/1494.0.7 Darwin/23.4.0',
  ])('%s is a bot', (userAgent) => {
    expect(get(userAgent)).toMatchObject({ isPrefetch: false, trafficClass: 'bot' });
  });
});

describe('unrecognised clients', () => {
  it.each([null, '', '   ', 'Mozilla/5.0', 'Mozilla/5.0 (compatible)', 'SomethingNew 3'])('%j is unknown, not human', (userAgent) => {
    expect(get(userAgent)).toEqual({ isPrefetch: false, trafficClass: 'unknown', deviceClass: 'unknown' });
  });
});

describe('prefetch', () => {
  it.each<[Record<string, string>, TrafficClass]>([
    [{ 'Next-Router-Prefetch': '1' }, 'prefetch'],
    [{ Purpose: 'prefetch' }, 'prefetch'],
    [{ 'Sec-Purpose': 'prefetch' }, 'prefetch'],
    [{ 'Sec-Purpose': 'prefetch;prerender' }, 'prefetch'],
    [{ 'sec-purpose': 'Prefetch; Anonymous-Client-IP' }, 'prefetch'],
    [{ 'X-MOZ': 'PREFETCH' }, 'prefetch'],
    [{ 'x-purpose': 'Preview' }, 'preview'],
    [{ purpose: '', PURPOSE: 'prefetch' }, 'prefetch'],
  ])('is recognised from %j', (headers, trafficClass) => {
    expect(get(WINDOWS_CHROME, headers)).toMatchObject({ isPrefetch: true, trafficClass });
  });

  it.each(['HEAD', 'OPTIONS', 'head'])('is recognised from the method %s', (method) => {
    expect(classify({ method, userAgent: IPHONE_SAFARI, headers: {} })).toEqual({
      isPrefetch: true, trafficClass: 'prefetch', deviceClass: 'mobile',
    });
  });

  it('labels a HEAD request of an unfurler as a preview that must still be skipped', () => {
    expect(classify({ method: 'HEAD', userAgent: 'Slackbot-LinkExpanding 1.0', headers: {} })).toMatchObject({
      isPrefetch: true, trafficClass: 'preview',
    });
  });

  it.each([
    {},
    { 'sec-fetch-mode': undefined, 'sec-fetch-dest': undefined },
    { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' },
    { 'next-router-prefetch': '0', purpose: undefined, 'x-purpose': '', 'sec-purpose': 'navigate' },
  ])('is not assumed from %j', (headers) => {
    expect(get(IPHONE_SAFARI, headers)).toEqual({ isPrefetch: false, trafficClass: 'human', deviceClass: 'mobile' });
  });
});
