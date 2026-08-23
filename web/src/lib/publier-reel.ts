import type { SupabaseClient } from "@supabase/supabase-js";
import { dechiffrer } from "./crypto";
import {
  creerConteneurReelInstagram,
  etatConteneur,
  publierConteneurInstagram,
  publierReelFacebook,
} from "./meta";
import type { Resultat } from "./publish";

/** Au-delà, on considère qu'Instagram ne finira jamais de préparer la vidéo. */
const PREPARATION_MAX_MS = 30 * 60_000;

type Compte = { platform: string; external_id: unknown; encrypted_credentials: unknown };

async function comptesDe(supabase: SupabaseClient, brandId: string) {
  const { data } = await supabase
    .from("social_accounts")
    .select("platform, external_id, encrypted_credentials")
    .eq("brand_id", brandId);
  return (p: string) => (data ?? []).find((c) => c.platform === p) as Compte | undefined;
}

async function journaliser(
  supabase: SupabaseClient,
  brandId: string,
  url: string,
  legende: string,
  resultats: Resultat[]
) {
  if (!resultats.length) return;
  await supabase.from("publication_log").insert(
    resultats.map((r) => ({
      brand_id: brandId,
      platform: r.platform,
      kind: "reel",
      status: r.status,
      remote_id: r.remote_id ?? null,
      caption: legende || null,
      media_url: url,
      error: r.error ?? null,
    }))
  );
}

/**
 * Premier temps d'un Reel. Facebook se règle ici même : sa session d'envoi se
 * termine en un passage, l'encodage se poursuit de leur côté. Instagram, lui,
 * ne rend qu'un conteneur qu'il faut laisser mûrir — on le remonte à l'appelant
 * pour qu'un passage suivant le publie, faute de quoi la fonction serait coupée
 * à soixante secondes en pleine attente.
 */
export async function demarrerReel(
  supabase: SupabaseClient,
  opts: { brandId: string; mediaPath: string; legende: string; cibles: string[] }
): Promise<{ resultats: Resultat[]; conteneurInstagram: string | null }> {
  const { brandId, mediaPath, legende, cibles } = opts;
  const compte = await comptesDe(supabase, brandId);
  const url = supabase.storage.from("media").getPublicUrl(mediaPath).data.publicUrl;

  const resultats: Resultat[] = [];
  let conteneurInstagram: string | null = null;

  if (cibles.includes("facebook")) {
    const fb = compte("facebook");
    if (!fb) resultats.push({ platform: "facebook", status: "failed", error: "Page non connectée" });
    else
      try {
        const id = await publierReelFacebook(
          String(fb.external_id),
          dechiffrer(String(fb.encrypted_credentials)),
          url,
          legende
        );
        resultats.push({ platform: "facebook", status: "published", remote_id: id });
      } catch (e) {
        resultats.push({ platform: "facebook", status: "failed", error: e instanceof Error ? e.message : "échec" });
      }
  }

  if (cibles.includes("instagram")) {
    const ig = compte("instagram");
    if (!ig) resultats.push({ platform: "instagram", status: "failed", error: "compte non connecté" });
    else
      try {
        conteneurInstagram = await creerConteneurReelInstagram(
          String(ig.external_id),
          dechiffrer(String(ig.encrypted_credentials)),
          url,
          legende
        );
      } catch (e) {
        resultats.push({ platform: "instagram", status: "failed", error: e instanceof Error ? e.message : "échec" });
      }
  }

  await journaliser(supabase, brandId, url, legende, resultats);
  return { resultats, conteneurInstagram };
}

/**
 * Second temps : on demande à Instagram si le conteneur est prêt. Tant qu'il ne
 * l'est pas, on rend la main sans rien publier — le passage suivant reviendra.
 * Passé une demi-heure, on abandonne plutôt que d'attendre indéfiniment.
 */
export async function acheverReelInstagram(
  supabase: SupabaseClient,
  opts: {
    brandId: string;
    mediaPath: string;
    legende: string;
    conteneurId: string;
    depuis: Date;
  }
): Promise<{ fini: boolean; resultat?: Resultat }> {
  const { brandId, mediaPath, legende, conteneurId, depuis } = opts;
  const url = supabase.storage.from("media").getPublicUrl(mediaPath).data.publicUrl;

  const compte = await comptesDe(supabase, brandId);
  const ig = compte("instagram");
  if (!ig) {
    const resultat: Resultat = { platform: "instagram", status: "failed", error: "compte non connecté" };
    await journaliser(supabase, brandId, url, legende, [resultat]);
    return { fini: true, resultat };
  }

  const jeton = dechiffrer(String(ig.encrypted_credentials));
  let etat;
  try {
    etat = await etatConteneur(conteneurId, jeton);
  } catch (e) {
    const resultat: Resultat = {
      platform: "instagram",
      status: "failed",
      error: e instanceof Error ? e.message : "échec",
    };
    await journaliser(supabase, brandId, url, legende, [resultat]);
    return { fini: true, resultat };
  }

  if (!etat.pret) {
    if (etat.echec) {
      const resultat: Resultat = {
        platform: "instagram",
        status: "failed",
        error: `Instagram n'a pas pu préparer la vidéo (${etat.echec})`,
      };
      await journaliser(supabase, brandId, url, legende, [resultat]);
      return { fini: true, resultat };
    }
    if (Date.now() - depuis.getTime() > PREPARATION_MAX_MS) {
      const resultat: Resultat = {
        platform: "instagram",
        status: "failed",
        error: "Instagram met trop de temps à préparer la vidéo, elle n'a pas été publiée",
      };
      await journaliser(supabase, brandId, url, legende, [resultat]);
      return { fini: true, resultat };
    }
    return { fini: false };
  }

  try {
    const id = await publierConteneurInstagram(String(ig.external_id), jeton, conteneurId);
    const resultat: Resultat = { platform: "instagram", status: "published", remote_id: id };
    await journaliser(supabase, brandId, url, legende, [resultat]);
    return { fini: true, resultat };
  } catch (e) {
    const resultat: Resultat = {
      platform: "instagram",
      status: "failed",
      error: e instanceof Error ? e.message : "échec",
    };
    await journaliser(supabase, brandId, url, legende, [resultat]);
    return { fini: true, resultat };
  }
}
