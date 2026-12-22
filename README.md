# Leaving Cert apps smart links

One share link per app: `https://leavingcertapps.ie/<app>/`.
iPhone/iPad go to the App Store, Android goes to Google Play (or a "coming soon" note), desktop sees both buttons.

- **Store links:** edit `apps.js`. When an Android app is released, paste its Play Store link into `android`.
- **New app:** `python3 make_page.py chemistry "Leaving Cert Chemistry Q&A" "One-line description"`, add `chemistry` to `apps.js`, put a 512x512 `icon.png` in the new folder.
- In each iOS app, set `PremiumConfig.shareLink` to that app's link.

## Visitor stats

`track.js` counts visits in [Ahrefs Web Analytics](https://app.ahrefs.com/web-analytics) (free up to 1 million events a month, no cookies).

- **Pages:** `/biology/` etc. is how many times that app's link was opened.
- **`store_open` event:** how many of those went on to the store, with the app's page and an `app` and `store` property. iPhones go automatically; on a computer it's a button click. In Ahrefs it has to be added once under Tracked events > New event > Custom event.
- iPhones are held on the page until the count is sent, for 1.5 seconds at most.
- To tell sources apart, share a link with a tag, e.g. `https://leavingcertapps.ie/biology/?utm_campaign=tiktok`.
- It can't see a link that was sent but never opened.
- The site's key is `LC_AHREFS_KEY` at the top of `apps.js`, and again in the script tag in `index.html`.

## Referral discount (WhatsApp share)

Each iOS app's paywall has a "Get X% off" button that opens WhatsApp with that app's link from this site.
Once WhatsApp opens, the paywall sells `<productID>.referral` (a cheaper non-consumable that unlocks the same course) instead of the standard product.

| App | Link | Standard product | Referral product |
|---|---|---|---|
| Biology | `/biology/` | `com.FinalLeavingBio.fullcourse` | `com.FinalLeavingBio.fullcourse.referral` |
| Business | `/business/` | `LCBusiness.fullcourse` | `LCBusiness.fullcourse.referral` |
| Chemistry | `/chemistry/` | `LeavingCertChemistry.fullcourse` | `LeavingCertChemistry.fullcourse.referral` |
| Economics | `/economics/` | `com.FinalLeavingEcon.fullcourse` | `com.FinalLeavingEcon.fullcourse.referral` |
| French | `/french/` | `com.FinalLeavingFrench.fullcourse` | `com.FinalLeavingFrench.fullcourse.referral` |
| Geography | `/geography/` | `com.FinalLeavingGeo.fullcourse` | `com.FinalLeavingGeo.fullcourse.referral` |
| German | `/german/` | `com.FinalLeavingGerman.fullcourse` | `com.FinalLeavingGerman.fullcourse.referral` |
| History | `/history/` | `com.FinalLeavingHist.fullcourse` | `com.FinalLeavingHist.fullcourse.referral` |
| Home Economics | `/home-economics/` | `com.FinalLeavingHomeEc.fullcourse` | `com.FinalLeavingHomeEc.fullcourse.referral` |
| Spanish | `/spanish/` | `com.FinalLeavingSpanish.fullcourse` | `com.FinalLeavingSpanish.fullcourse.referral` |

The share button only appears when the App Store returns both products, so an app is safe to ship before its referral product is approved.
