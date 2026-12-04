import cloudflare from "@astrojs/cloudflare";
import react from "@astrojs/react";
import { d1, r2 } from "@emdash-cms/cloudflare";
import { defineConfig, fontProviders } from "astro/config";
import emdash from "emdash/astro";
import { google } from "emdash/auth/providers/google";
import { emdashSmtp } from "emdash-smtp";

export default defineConfig({
	output: "server",
	adapter: cloudflare(),
	image: {
		layout: "constrained",
		responsiveStyles: true,
	},
	integrations: [
		react(),
		emdash({
			// The public origin. Magic links, invites, recovery mail, sitemaps,
			// canonical URLs and passkeys all read it, so it must not fall back to
			// the workers.dev hostname the deployment was set up on.
			siteUrl: "https://sterettcreekvillagetrustee.com",
			database: d1({ binding: "DB", session: "auto", coalesce: true }),
			// Lossless PDF compression happens in src/worker.ts, which rewrites
			// PDFs with qpdf before the upload route sees them. Storage stays plain R2.
			storage: r2({ binding: "MEDIA" }),
			// Cloudflare's edge accepts 100 MB request bodies on the free plan, so
			// that is the ceiling for anything uploaded through the Worker.
			maxUploadSize: 100 * 1024 * 1024,
			authProviders: [google()],
			plugins: [emdashSmtp()]
		}),
	],
	devToolbar: { enabled: false },
	// Astro generates a metric-matched fallback face per family so text does not
	// reflow when the woff2 files arrive. Its optimizer derives every face's
	// size-adjust from a single file per family, and for Newsreader that file is
	// the italic one (90.17% instead of the 98.43% the headings need), so the
	// generated fallback is ~8% too narrow and the headings visibly jump. The
	// fallbacks below are therefore declared per weight and style in
	// src/styles/theme.css, and Astro's own generation is switched off.
	fonts: [
		{
			provider: fontProviders.google(),
			name: "Newsreader",
			cssVariable: "--font-display",
			weights: [400, 500, 600],
			styles: ["normal", "italic"],
			subsets: ["latin"],
			fallbacks: ["Village Display Fallback", "Georgia", "serif"],
			optimizedFallbacks: false,
		},
		{
			provider: fontProviders.google(),
			name: "Inter",
			cssVariable: "--font-body",
			weights: [400, 500, 600],
			subsets: ["latin"],
			fallbacks: ["Village Body Fallback", "Arial", "Helvetica", "sans-serif"],
			optimizedFallbacks: false,
		},
	],
});
