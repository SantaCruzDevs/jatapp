import type { NextConfig } from "next";

// Original:
// function getDynamicSupabaseImagePatterns() {
//   const patterns = [{ protocol: "https", hostname: "sfasatzcowqwrtgsbagh.supabase.co" }];
//   ... if (host && (!host.includes("kttrzfwgccsukwkgogox") || isProdDeploy)) patterns.push({ protocol: "https", hostname: host });
// }
// Motivo del reemplazo: restringir `remotePatterns` exclusivamente a los hostnames autorizados (Staging y Producción en despliegue autorizado) sin aceptar hostnames arbitrarios desde variables de entorno.
export function getDynamicSupabaseImagePatterns() {
  const patterns: { protocol: "https"; hostname: string }[] = [
    {
      protocol: "https",
      hostname: "sfasatzcowqwrtgsbagh.supabase.co",
    },
  ];
  const rawUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  if (rawUrl) {
    try {
      const parsed = new URL(rawUrl);
      const isProdDeploy =
        process.env.NODE_ENV !== "development" &&
        ((process.env.VERCEL === "1" && process.env.VERCEL_ENV === "production") ||
          process.env.JATAPP_PRODUCTION_DEPLOY === "true");
      if (
        parsed.protocol === "https:" &&
        parsed.hostname.toLowerCase() === "kttrzfwgccsukwkgogox.supabase.co" &&
        isProdDeploy
      ) {
        patterns.push({ protocol: "https", hostname: "kttrzfwgccsukwkgogox.supabase.co" });
      }
    } catch {
      // Ignorar URL inválida durante evaluación de configuración
    }
  }
  return patterns;
}

const nextConfig: NextConfig = {
  allowedDevOrigins: ['192.168.1.9', '30.30.30.102'],
  images: {
    remotePatterns: [
      {
        protocol: "https",
        hostname: "images.unsplash.com",
      },
      // Original:
      // {
      //   protocol: "https",
      //   hostname: "kttrzfwgccsukwkgogox.supabase.co",
      // },
      // Motivo del reemplazo: apuntaba fijo a Producción; se reemplaza por resolución dinámica basada en NEXT_PUBLIC_SUPABASE_URL permitiendo Staging en desarrollo y Producción solo en despliegue autorizado.
      ...getDynamicSupabaseImagePatterns(),
    ],
  },
};

export default nextConfig;
