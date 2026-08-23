/** Appels à l'API Graph de Meta, isolés ici pour rester testables. */

const GRAPH = "https://graph.facebook.com/v21.0";

export const SCOPES = [
  "pages_show_list",
  "pages_read_engagement",
  "pages_manage_posts",
  "instagram_basic",
  "instagram_content_publish",
  "instagram_manage_insights",
  "read_insights",
  "business_management",
].join(",");

/**
 * Avec « Facebook Login for Business », les permissions ne se demandent plus
 * par une liste de scopes : elles sont portées par une configuration créée
 * côté Meta. Passer scope en même temps déclenche « Invalid Scopes ».
 */
export function urlAutorisation(redirectUri: string, etat: string): string {
  const p = new URLSearchParams({
    client_id: process.env.META_APP_ID ?? "",
    redirect_uri: redirectUri,
    state: etat,
    response_type: "code",
  });
  const config = process.env.META_LOGIN_CONFIG_ID;
  if (config) p.set("config_id", config);
  else p.set("scope", SCOPES);
  return `https://www.facebook.com/v21.0/dialog/oauth?${p.toString()}`;
}

async function graph<T>(chemin: string, params: Record<string, string>): Promise<T> {
  const url = `${GRAPH}/${chemin}?${new URLSearchParams(params).toString()}`;
  const r = await fetch(url, { cache: "no-store" });
  const json = await r.json();
  if (!r.ok || json.error) {
    throw new Error(json?.error?.message ?? `Appel ${chemin} en échec (${r.status})`);
  }
  return json as T;
}

async function graphPost<T>(chemin: string, params: Record<string, string>): Promise<T> {
  const r = await fetch(`${GRAPH}/${chemin}`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(params).toString(),
    cache: "no-store",
  });
  const json = await r.json();
  if (!r.ok || json.error) {
    throw new Error(json?.error?.message ?? `Publication en échec (${r.status})`);
  }
  return json as T;
}

/** Code d'autorisation -> jeton utilisateur courte durée -> jeton longue durée (60 jours). */
export async function jetonLongueDuree(code: string, redirectUri: string) {
  const court = await graph<{ access_token: string }>("oauth/access_token", {
    client_id: process.env.META_APP_ID ?? "",
    client_secret: process.env.META_APP_SECRET ?? "",
    redirect_uri: redirectUri,
    code,
  });
  const long = await graph<{ access_token: string; expires_in?: number }>("oauth/access_token", {
    grant_type: "fb_exchange_token",
    client_id: process.env.META_APP_ID ?? "",
    client_secret: process.env.META_APP_SECRET ?? "",
    fb_exchange_token: court.access_token,
  });
  return long;
}

export type PageMeta = {
  id: string;
  name: string;
  access_token: string;
  instagram_business_account?: { id: string; username?: string };
};

/** Pages administrées, avec le compte Instagram professionnel éventuellement rattaché. */
export async function pagesDuCompte(jetonUtilisateur: string): Promise<PageMeta[]> {
  const r = await graph<{ data: PageMeta[] }>("me/accounts", {
    access_token: jetonUtilisateur,
    fields: "id,name,access_token,instagram_business_account{id,username}",
    limit: "50",
  });
  return r.data ?? [];
}

/**
 * Instagram télécharge l'image de son côté avant de pouvoir la publier. Tant
 * que le conteneur n'est pas FINISHED, media_publish répond « Media ID is not
 * available ». On patiente donc, sans dépasser une trentaine de secondes.
 */
async function attendreConteneur(conteneurId: string, jeton: string) {
  for (let essai = 0; essai < 15; essai++) {
    const r = await graph<{ status_code?: string; status?: string }>(conteneurId, {
      fields: "status_code,status",
      access_token: jeton,
    });
    if (r.status_code === "FINISHED") return;
    if (r.status_code === "ERROR" || r.status_code === "EXPIRED") {
      throw new Error(`Instagram n'a pas pu préparer l'image (${r.status ?? r.status_code})`);
    }
    await new Promise((res) => setTimeout(res, 2000));
  }
  throw new Error("Instagram met trop de temps à préparer l'image, réessayez");
}

/** Publie une story Instagram à partir d'une image accessible publiquement. */
export async function publierStoryInstagram(igUserId: string, jetonPage: string, imageUrl: string) {
  const conteneur = await graphPost<{ id: string }>(`${igUserId}/media`, {
    image_url: imageUrl,
    media_type: "STORIES",
    access_token: jetonPage,
  });
  await attendreConteneur(conteneur.id, jetonPage);
  const publie = await graphPost<{ id: string }>(`${igUserId}/media_publish`, {
    creation_id: conteneur.id,
    access_token: jetonPage,
  });
  return publie.id;
}

/** Publie une photo dans le fil Instagram, avec sa légende. */
export async function publierPhotoInstagram(
  igUserId: string,
  jetonPage: string,
  imageUrl: string,
  legende: string
) {
  const conteneur = await graphPost<{ id: string }>(`${igUserId}/media`, {
    image_url: imageUrl,
    caption: legende,
    access_token: jetonPage,
  });
  await attendreConteneur(conteneur.id, jetonPage);
  const publie = await graphPost<{ id: string }>(`${igUserId}/media_publish`, {
    creation_id: conteneur.id,
    access_token: jetonPage,
  });
  return publie.id;
}

/** Publie une photo sur la Page Facebook, avec sa légende. */
export async function publierPhotoFacebook(pageId: string, jetonPage: string, imageUrl: string, message: string) {
  const r = await graphPost<{ id: string; post_id?: string }>(`${pageId}/photos`, {
    url: imageUrl,
    message,
    access_token: jetonPage,
  });
  return r.post_id ?? r.id;
}

/**
 * Un Reel Instagram part en deux temps. Ici le premier : on dépose la vidéo,
 * Meta répond par un conteneur qu'il faut laisser mûrir. Rien n'est publié.
 * `partagerAuFil` fait aussi apparaître le Reel dans le fil du compte.
 */
export async function creerConteneurReelInstagram(
  igUserId: string,
  jetonPage: string,
  videoUrl: string,
  legende: string,
  partagerAuFil = true
): Promise<string> {
  const conteneur = await graphPost<{ id: string }>(`${igUserId}/media`, {
    media_type: "REELS",
    video_url: videoUrl,
    caption: legende,
    share_to_feed: partagerAuFil ? "true" : "false",
    access_token: jetonPage,
  });
  return conteneur.id;
}

export type EtatConteneur = { pret: boolean; echec?: string };

/**
 * Où en est la préparation d'un conteneur. On ne bloque pas en attendant :
 * la fonction serverless est coupée à soixante secondes, et une vidéo peut
 * demander plusieurs minutes. Le passage suivant du planificateur reviendra.
 */
export async function etatConteneur(conteneurId: string, jeton: string): Promise<EtatConteneur> {
  const r = await graph<{ status_code?: string; status?: string }>(conteneurId, {
    fields: "status_code,status",
    access_token: jeton,
  });
  if (r.status_code === "FINISHED") return { pret: true };
  if (r.status_code === "ERROR" || r.status_code === "EXPIRED") {
    return { pret: false, echec: r.status ?? r.status_code };
  }
  return { pret: false };
}

/** Second temps : le conteneur est prêt, on le publie. */
export async function publierConteneurInstagram(
  igUserId: string,
  jetonPage: string,
  conteneurId: string
): Promise<string> {
  const publie = await graphPost<{ id: string }>(`${igUserId}/media_publish`, {
    creation_id: conteneurId,
    access_token: jetonPage,
  });
  return publie.id;
}

/**
 * Un Reel Facebook ne passe pas par /photos ni par un conteneur : c'est une
 * session d'envoi en trois étapes. On profite de ce que la vidéo est déjà
 * accessible publiquement pour laisser Facebook aller la chercher lui-même
 * (en-tête `file_url`), plutôt que de faire transiter le fichier par nous.
 * La finalisation rend la main tout de suite, l'encodage se poursuit chez eux.
 */
export async function publierReelFacebook(
  pageId: string,
  jetonPage: string,
  videoUrl: string,
  description: string
): Promise<string> {
  const debut = await graphPost<{ video_id: string; upload_url: string }>(`${pageId}/video_reels`, {
    upload_phase: "start",
    access_token: jetonPage,
  });

  const envoi = await fetch(debut.upload_url, {
    method: "POST",
    headers: {
      Authorization: `OAuth ${jetonPage}`,
      file_url: videoUrl,
    },
    cache: "no-store",
  });
  const retour = await envoi.json().catch(() => ({}));
  if (!envoi.ok || retour?.error || retour?.success === false) {
    throw new Error(retour?.error?.message ?? `Facebook n'a pas pu récupérer la vidéo (${envoi.status})`);
  }

  await graphPost<{ success?: boolean }>(`${pageId}/video_reels`, {
    upload_phase: "finish",
    video_id: debut.video_id,
    video_state: "PUBLISHED",
    description,
    access_token: jetonPage,
  });

  return debut.video_id;
}
