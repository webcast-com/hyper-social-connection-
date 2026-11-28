import type { Metadata, Viewport } from 'next';
import './globals.css';
import Navbar from '@/components/Navbar';
import SiteFooter from '@/components/SiteFooter';
import LaunchScreen, { LAUNCH_SCREEN_SCRIPT } from '@/components/LaunchScreen';
import { db, hasDatabase } from '@/lib/prisma';
import { getViewer } from '@/lib/viewer';
import { getSiteUrl } from '@/lib/site-url';
import { getSiteMetadata } from '@/components/SEO/SEOMeta';
import { GOOGLE_FONTS_STYLESHEET } from '@/lib/fonts';
import { Analytics } from '@vercel/analytics/next';

const siteUrl = getSiteUrl();

export const metadata: Metadata = getSiteMetadata(siteUrl);

// `viewport-fit=cover` lets the CSS `env(safe-area-inset-*)` variables work
// on notched phones, which the mobile bottom nav uses for its padding.
export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
  colorScheme: 'dark',
  themeColor: '#08111f',
};

// The app renders the signed-in viewer per request, so skip static
// prerendering (also keeps builds from needing live DB credentials).
export const dynamic = 'force-dynamic';

// Keep the single PopAds installation in the shared root layout; do not add
// page-level copies. Its window-level guard also prevents reinjection.
const POPADS_SCRIPT = `/*<![CDATA[/* */
(function(){var w=window,z="f927583f7d4008399ed148a298f29426",a=[["siteId",467-594*366-380+5545630],["minBid",0],["popundersPerIP","3:1,5:1"],["delayBetween",15],["default",false],["defaultPerDay",0],["topmostLayer","always"]],c=["d3d3Lm5jbjRhZHMuY29tL2pmb3JtbHkubWluLmNzcw==","ZDNnNW92Zm5nanc5YncuY2xvdWRmcm9udC5uZXQvbE1SL2Rwb2x5Z2xvdC5taW4uanM=","d3d3LnVtdW9la3dhem4uY29tL2Fmb3JtbHkubWluLmNzcw==","d3d3Lmlyc2JpampyaXp3ZmUuY29tL0VQcU9IL3hwb2x5Z2xvdC5taW4uanM="],x=-1,u,v,e=function(){clearTimeout(v);x++;if(c[x]&&!(1821822249000<(new Date).getTime()&&1<x)){u=w.document.createElement("script");u.type="text/javascript";u.async=!0;var j=w.document.getElementsByTagName("script")[0];u.src="https://"+atob(c[x]);u.crossOrigin="anonymous";u.onerror=e;u.onload=function(){clearTimeout(v);w[z.slice(0,16)+z.slice(0,16)]||e()};v=setTimeout(e,5E3);j.parentNode.insertBefore(u,j)}};if(!w[z]){try{Object.freeze(w[z]=a)}catch(e){}e()}})();
/*]]>/* */`;

function DocumentHead() {
  return (
    <head>
      <link rel="preconnect" href="https://fonts.googleapis.com" />
      <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
      <link rel="stylesheet" href={GOOGLE_FONTS_STYLESHEET} />
      <meta name="fo-verify" content="14ce23b7-528a-4490-88f7-5f3043e433e6" />
      {/* Before the first paint: an installed app opens on the launch screen. */}
      <script dangerouslySetInnerHTML={{ __html: LAUNCH_SCREEN_SCRIPT }} />
      <script type="text/javascript" data-cfasync="false" dangerouslySetInnerHTML={{ __html: POPADS_SCRIPT }} />
    </head>
  );
}

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const user = await getViewer();

  // Navigation is public. Each protected page/action still enforces its own
  // authentication; guests see sign-in/sign-up controls instead of an identity.
  let unread: { id: number }[] = [];
  if (user && hasDatabase) {
    try {
      unread = await db.orm.public.Notification.where({ userId: user.id, isRead: 0 }).select('id').all();
    } catch (err) {
      console.warn('[layout] notifications query failed:', (err as Error)?.message);
      unread = [];
    }
  }

  return (
    <html lang="en" className="dark" suppressHydrationWarning>
      <DocumentHead />
      <body className="font-sans app-page-bg bg-gray-100 dark:bg-gray-900 min-h-screen" suppressHydrationWarning>
        <LaunchScreen />
        <Navbar user={user} unreadCount={unread.length} isDemo={!hasDatabase} />
        {/* Shared safe-area-aware spacing keeps content above the mobile tabs. */}
        <main className="app-main app-surface max-w-7xl mx-auto">{children}</main>
        <SiteFooter />
        <Analytics />
      </body>
    </html>
  );
}
