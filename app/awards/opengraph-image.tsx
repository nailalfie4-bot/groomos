import { ImageResponse } from "next/og";

// On-brand 1200x630 preview card for the awards offer, shared on Instagram and
// in the awards email. Mirrors the site's root OG card (same palette + lockup).
export const runtime = "nodejs";
export const alt =
  "GroomOS — Official UK Pet Tech Partner of the Pet Industry Awards 2026. Grooming entrants get 60 days free.";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

export default function AwardsOpengraphImage() {
  return new ImageResponse(
    (
      <div
        style={{
          height: "100%",
          width: "100%",
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
          backgroundColor: "#FCF6F4",
          padding: "72px 84px",
          fontFamily: "sans-serif",
        }}
      >
        {/* Brand lockup + awards pill */}
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 18 }}>
            <div style={{ display: "flex", height: 52, width: 52, borderRadius: 16, backgroundColor: "#C9756B" }} />
            <div style={{ fontSize: 34, fontWeight: 700, color: "#2A2422", letterSpacing: -0.5 }}>GroomOS</div>
          </div>
          <div
            style={{
              display: "flex",
              fontSize: 22,
              fontWeight: 600,
              color: "#A8524A",
              backgroundColor: "#F7E6E2",
              border: "1px solid #EBC9C2",
              borderRadius: 999,
              padding: "10px 22px",
            }}
          >
            Pet Industry Awards 2026
          </div>
        </div>

        {/* Headline */}
        <div style={{ display: "flex", flexDirection: "column" }}>
          <div
            style={{
              fontSize: 26,
              fontWeight: 700,
              letterSpacing: 2,
              textTransform: "uppercase",
              color: "#C9756B",
              marginBottom: 18,
            }}
          >
            Official UK Pet Tech Partner
          </div>
          <div style={{ fontSize: 78, fontWeight: 800, color: "#2A2422", lineHeight: 1.05, letterSpacing: -2 }}>
            60 days of GroomOS,
          </div>
          <div style={{ fontSize: 78, fontWeight: 800, color: "#C9756B", lineHeight: 1.05, letterSpacing: -2 }}>
            free for grooming entrants.
          </div>
        </div>

        {/* Subline */}
        <div style={{ fontSize: 29, color: "#8A7470" }}>
          Online booking · deposits · client records — no card required
        </div>
      </div>
    ),
    { ...size },
  );
}
