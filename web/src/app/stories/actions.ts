"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { supabaseServer } from "@/lib/supabase/server";
import { depuisSaisieParis, iso, mondayOf } from "@/lib/semaine";
import { unTheme } from "@/lib/design";
import { identite } from "@/lib/marque";
import { rendreElement } from "@/lib/story-render";
import { gabaritElement, legendeGabarit, type Gabarit } from "@/lib/gabarits";
import { publierMedia } from "@/lib/publier-media";

/**
 * Un visuel importé part sans passer par la fabrique d'images : il est déjà
 * au stockage, on le publie tel quel — tout de suite ou à l'heure dite.
 */
export async function publierImport(formData: FormData) {
  const chemin = String(formData.get("chemin") ?? "");
  const legende = ((formData.get("legende") as string) ?? "").trim();
  const format = String(formData.get("format") ?? "story");
  const mode = String(formData.get("mode") ?? "maintenant");
  const quand = String(formData.get("quand") ?? "");
  const cibles = [
    formData.get("instagram") === "on" ? "instagram" : null,
    formData.get("facebook") === "on" ? "facebook" : null,
  ].filter(Boolean) as string[];

  const retour = (p: string) => redirect(`/stories?g=import&${p}`);
  if (!chemin) retour("err=Choisissez%20d%27abord%20un%20fichier");
  if (!cibles.length) retour("err=Choisissez%20au%20moins%20un%20r%C3%A9seau");

  const supabase = await supabaseServer();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const { data: brands } = await supabase.from("brands").select("id").limit(1);
  const brandId = brands?.[0]?.id as string | undefined;
  if (!brandId) retour("err=Marque%20introuvable");
  // On ne publie que ce qui appartient bien à la marque.
  if (!chemin.startsWith(`${brandId}/`)) retour("err=Fichier%20introuvable");

  // Un Reel n'est jamais publié dans la foulée : Instagram prépare la vidéo
  // bien au-delà des soixante secondes d'une fonction. Il part donc toujours
  // par le planificateur, avec une échéance immédiate quand on veut l'envoyer
  // maintenant — le passage suivant s'en charge, en deux temps.
  const estReel = format === "reel";

  try {
    if (mode === "maintenant" && !estReel) {
      const resultats = await publierMedia(supabase, {
        brandId: brandId!,
        mediaPath: chemin,
        legende,
        cibles,
        format,
      });
      revalidatePath("/journal");
      const echecs = resultats.filter((r) => r.status === "failed");
      if (echecs.length) retour(`err=${encodeURIComponent(echecs.map((e) => `${e.platform} : ${e.error}`).join(" · "))}`);
      retour(`ok=${encodeURIComponent(`Publiée sur ${resultats.map((r) => r.platform).join(" et ")}`)}`);
    }

    const depart =
      mode === "maintenant" ? new Date() : quand ? depuisSaisieParis(quand) : new Date(Date.now() + 10 * 60_000);
    if (Number.isNaN(depart.getTime())) retour("err=Date%20invalide");
    const { error } = await supabase.from("story_jobs").insert({
      brand_id: brandId,
      run_at: depart.toISOString(),
      monday: iso(mondayOf(0)),
      kind: estReel ? "reel" : "photo",
      format,
      media_path: chemin,
      caption: legende,
      targets: cibles,
      origin: "import",
    });
    if (error) retour(`err=${encodeURIComponent(error.message)}`);
    revalidatePath("/journal");
    if (mode === "maintenant") {
      retour(
        `ok=${encodeURIComponent(
          "Reel confié au planificateur : Instagram doit d'abord préparer la vidéo, le départ suit dans les minutes qui viennent. Suivez-le depuis le Journal."
        )}`
      );
    }
    retour(
      `ok=${encodeURIComponent(
        `Programmée le ${depart.toLocaleString("fr-FR", {
          timeZone: "Europe/Paris",
          day: "numeric",
          month: "long",
          hour: "2-digit",
          minute: "2-digit",
        })}, annulable depuis le Journal`
      )}`
    );
  } catch (e) {
    if (e && typeof e === "object" && "digest" in e && String((e as { digest?: string }).digest).startsWith("NEXT_REDIRECT")) {
      throw e;
    }
    retour(`err=${encodeURIComponent(e instanceof Error ? e.message : "publication impossible")}`);
  }
}

/**
 * Ajouter un plat à la carte sans quitter le composeur de menu : il est
 * enregistré dans la carte de la marque (la même que l'écran Ma marque) et
 * réapparaît donc dans tous les menus des semaines suivantes.
 */
export async function ajouterPlat(formData: FormData) {
  const nom = String(formData.get("nouveau_nom") ?? "").trim();
  const prix = String(formData.get("nouveau_prix") ?? "").replace(",", ".").replace("€", "").trim();
  if (!nom) redirect("/stories?g=menu&err=Indiquez%20le%20nom%20du%20plat");

  const supabase = await supabaseServer();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");
  const { data: brands } = await supabase.from("brands").select("id").limit(1);
  const brandId = brands?.[0]?.id as string | undefined;
  if (!brandId) redirect("/stories?g=menu&err=Marque%20introuvable");

  const cents = prix ? Math.round(parseFloat(prix) * 100) : null;
  const { error } = await supabase
    .from("products")
    .insert({ brand_id: brandId, name: nom, price_cents: Number.isFinite(cents) ? cents : null });
  if (error) redirect(`/stories?g=menu&err=${encodeURIComponent(error.message)}`);
  revalidatePath("/stories");
  revalidatePath("/marque");
  redirect(`/stories?g=menu&ok=${encodeURIComponent(`« ${nom} » ajouté à votre carte`)}`);
}

/**
 * Une story de gabarit part comme n'importe quelle photo : on fabrique l'image,
 * on la dépose au stockage, puis on la publie tout de suite ou à l'heure dite.
 */
export async function publierGabarit(formData: FormData) {
  const gabarit = (String(formData.get("gabarit") ?? "plat") || "plat") as Gabarit;
  const themeCle = String(formData.get("theme") ?? "vert");
  const media = (formData.get("media") as string) || null;
  const format = String(formData.get("format") ?? "story");
  const mode = String(formData.get("mode") ?? "maintenant");
  const quand = String(formData.get("quand") ?? "");
  const cibles = [
    formData.get("instagram") === "on" ? "instagram" : null,
    formData.get("facebook") === "on" ? "facebook" : null,
  ].filter(Boolean) as string[];

  // Menu de la semaine : les plats cochés arrivent en JSON depuis le formulaire.
  let menuPlats: { nom: string; prix: string }[] | undefined;
  try {
    const brut = (formData.get("plats") as string) || "";
    if (brut) menuPlats = JSON.parse(brut);
  } catch {
    menuPlats = undefined;
  }

  const champs = {
    titre: (formData.get("titre") as string) || undefined,
    sous: (formData.get("sous") as string) || undefined,
    prix: (formData.get("prix") as string) || undefined,
    texte: (formData.get("texte") as string) || undefined,
    auteur: (formData.get("auteur") as string) || undefined,
    lieu: (formData.get("lieu") as string) || undefined,
    enseigne: (formData.get("enseigne") as string) || undefined,
    menuPlats,
  };

  const retour = (p: string) => redirect(`/stories?g=${gabarit}&${p}`);
  if (!cibles.length) retour("err=Choisissez%20au%20moins%20un%20r%C3%A9seau");
  if (gabarit === "avis" && !champs.texte) retour("err=Recopiez%20l%27avis%20avant%20de%20publier");
  if (gabarit === "menu" && !menuPlats?.length)
    retour("err=Cochez%20d%27abord%20les%20plats%20de%20la%20semaine");

  const supabase = await supabaseServer();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const { data: brands } = await supabase.from("brands").select("id").limit(1);
  const brandId = brands?.[0]?.id as string | undefined;
  if (!brandId) retour("err=Marque%20introuvable");

  try {
    const photoUrl = media ? supabase.storage.from("media").getPublicUrl(media).data.publicUrl : null;
    const image = await rendreElement(
      gabaritElement(gabarit, await unTheme(supabase, brandId, themeCle), {
        ...champs,
        photoUrl,
        identite: await identite(supabase, brandId),
      })
    );
    const png = Buffer.from(await image.arrayBuffer());

    const chemin = `${brandId}/gabarits/${gabarit}-${Date.now()}.png`;
    const { error: upErr } = await supabase.storage
      .from("media")
      .upload(chemin, png, { contentType: "image/png", upsert: false });
    if (upErr) throw new Error(upErr.message);

    const legende = legendeGabarit(gabarit, champs);

    if (mode === "maintenant") {
      const resultats = await publierMedia(supabase, {
        brandId: brandId!,
        mediaPath: chemin,
        legende,
        cibles,
        format,
      });
      revalidatePath("/journal");
      const echecs = resultats.filter((r) => r.status === "failed");
      if (echecs.length) retour(`err=${encodeURIComponent(echecs.map((e) => `${e.platform} : ${e.error}`).join(" · "))}`);
      retour(`ok=${encodeURIComponent(`Publiée sur ${resultats.map((r) => r.platform).join(" et ")}`)}`);
    }

    const depart = quand ? depuisSaisieParis(quand) : new Date(Date.now() + 10 * 60_000);
    if (Number.isNaN(depart.getTime())) retour("err=Date%20invalide");
    const { error } = await supabase.from("story_jobs").insert({
      brand_id: brandId,
      run_at: depart.toISOString(),
      monday: iso(mondayOf(0)),
      kind: "photo",
      format,
      media_path: chemin,
      caption: legende,
      targets: cibles,
      origin: "gabarit",
    });
    if (error) retour(`err=${encodeURIComponent(error.message)}`);
    revalidatePath("/journal");
    retour(
      `ok=${encodeURIComponent(
        `Programmée le ${depart.toLocaleString("fr-FR", {
          timeZone: "Europe/Paris",
          day: "numeric",
          month: "long",
          hour: "2-digit",
          minute: "2-digit",
        })}, annulable depuis le Journal`
      )}`
    );
  } catch (e) {
    if (e && typeof e === "object" && "digest" in e && String((e as { digest?: string }).digest).startsWith("NEXT_REDIRECT")) {
      throw e;
    }
    retour(`err=${encodeURIComponent(e instanceof Error ? e.message : "publication impossible")}`);
  }
}
