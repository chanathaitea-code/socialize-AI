"use client";

import { useState } from "react";
import { supabaseBrowser } from "@/lib/supabase/client";

// Format d'une story : on ne dépasse pas ces côtés, on ne recadre jamais.
const LARGEUR_MAX = 1080;
const HAUTEUR_MAX = 1920;
const POIDS_GARDE = 2_500_000;
// Au-delà, le stockage refuse le fichier : mieux vaut le dire avant l'envoi.
const POIDS_MAX = 50 * 1024 * 1024;

/**
 * Prépare le visuel importé sans le dénaturer : s'il est déjà à la bonne
 * taille, il part tel quel ; sinon on le réduit. Un PNG reste un PNG pour
 * garder les textes nets, le reste devient un JPEG de bonne qualité.
 */
async function preparer(file: File): Promise<{ blob: Blob; ext: string }> {
  // Une vidéo part telle quelle : la redimensionner dans un canvas la
  // détruirait, et un ré-encodage côté navigateur n'a pas sa place ici.
  if (file.type.startsWith("video/")) {
    const ext = (file.name.split(".").pop() ?? "mp4").toLowerCase().replace(/[^a-z0-9]/g, "") || "mp4";
    return { blob: file, ext };
  }
  try {
    const bitmap = await createImageBitmap(file);
    const ratio = Math.min(1, LARGEUR_MAX / bitmap.width, HAUTEUR_MAX / bitmap.height);
    const dejaBon = ratio === 1 && file.size <= POIDS_GARDE;
    if (dejaBon && (file.type === "image/jpeg" || file.type === "image/png")) {
      bitmap.close?.();
      return { blob: file, ext: file.type === "image/png" ? "png" : "jpg" };
    }
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bitmap.width * ratio);
    canvas.height = Math.round(bitmap.height * ratio);
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("canvas indisponible");
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close?.();
    const enPng = file.type === "image/png";
    const blob = await new Promise<Blob | null>((r) =>
      canvas.toBlob(r, enPng ? "image/png" : "image/jpeg", enPng ? undefined : 0.9)
    );
    if (!blob) throw new Error("préparation impossible");
    return { blob, ext: enPng ? "png" : "jpg" };
  } catch {
    const ext = (file.name.split(".").pop() ?? "jpg").toLowerCase().replace(/[^a-z0-9]/g, "") || "jpg";
    return { blob: file, ext };
  }
}

/**
 * Importer sa propre story : le visuel fabriqué ailleurs (Canva, une IA, un
 * graphiste) arrive tel quel, on choisit les réseaux et l'heure, il part
 * par le même circuit que les autres — annulable depuis le Journal.
 */
export default function Importeur({
  brandId,
  defautQuand,
  publier,
}: {
  brandId: string;
  defautQuand: string;
  publier: (fd: FormData) => void;
}) {
  const [chemin, setChemin] = useState<string | null>(null);
  const [url, setUrl] = useState<string | null>(null);
  const [video, setVideo] = useState(false);
  const [envoi, setEnvoi] = useState(false);
  const [erreur, setErreur] = useState<string | null>(null);

  async function envoyer(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setErreur(null);
    if (file.size > POIDS_MAX) {
      setErreur(`Fichier trop lourd (${Math.round(file.size / 1024 / 1024)} Mo). La limite est de 50 Mo.`);
      e.target.value = "";
      return;
    }
    setVideo(file.type.startsWith("video/"));
    setEnvoi(true);
    try {
      const supabase = supabaseBrowser();
      const { blob, ext } = await preparer(file);
      const destination = `${brandId}/imports/${Date.now()}.${ext}`;
      const { error: upErr } = await supabase.storage
        .from("media")
        .upload(destination, blob, { contentType: blob.type || "image/jpeg", upsert: false });
      if (upErr) throw new Error(upErr.message);
      setChemin(destination);
      setUrl(supabase.storage.from("media").getPublicUrl(destination).data.publicUrl);
    } catch (err) {
      setErreur(err instanceof Error ? err.message : "envoi impossible");
    } finally {
      setEnvoi(false);
      e.target.value = "";
    }
  }

  return (
    <div className="mt-6 grid md:grid-cols-[1fr_320px] gap-6 items-start">
      <div className="bg-white border border-gray-200 rounded-xl p-5 grid gap-4">
        <div className="text-sm">
          <span className="block font-semibold text-[#12211c] mb-1">Votre visuel</span>
          <p className="text-xs text-gray-500 mb-3">
            Une image ou une vidéo fabriquée où vous voulez — Canva, une IA, un monteur — publiée telle
            quelle, sans retouche ni habillage. Le format idéal est 1080×1920, et une vidéo part en Reel.
            Cinquante mégaoctets au maximum.
          </p>
          <label className="inline-flex items-center gap-2 cursor-pointer">
            <span
              className={`text-sm rounded-lg px-4 py-2 font-semibold text-white ${
                envoi ? "bg-gray-400" : "bg-[#0f6b53] hover:opacity-90"
              }`}
            >
              {envoi ? "Envoi…" : chemin ? "Changer de fichier" : "Choisir une image ou une vidéo"}
            </span>
            <input
              type="file"
              accept="image/*,video/*"
              className="hidden"
              disabled={envoi}
              onChange={envoyer}
            />
          </label>
          {erreur && (
            <p className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2 mt-2">
              Envoi impossible : {erreur}
            </p>
          )}
        </div>

        {chemin && (
          <form action={publier} className="grid gap-4 border-t border-gray-100 pt-4">
            <input type="hidden" name="chemin" value={chemin} />

            <label className="text-sm">
              <span className="block font-semibold text-[#12211c] mb-1">Légende</span>
              <textarea
                name="legende"
                rows={3}
                placeholder="Utile surtout dans le fil — une story part très bien sans légende."
                className="w-full border border-gray-300 rounded-lg px-3 py-2"
              />
            </label>

            <div className="flex gap-4 items-center flex-wrap text-sm">
              {video ? (
                <>
                  <input type="hidden" name="format" value="reel" />
                  <span className="rounded-lg px-2 py-1.5 bg-[#e5f2ee] text-[#0f6b53] font-semibold">En Reel</span>
                </>
              ) : (
                <select
                  name="format"
                  defaultValue="story"
                  className="border border-gray-300 rounded-lg px-2 py-1.5 bg-white"
                >
                  <option value="story">En story</option>
                  <option value="post">Dans le fil</option>
                </select>
              )}
              <label className="flex items-center gap-1.5">
                <input type="checkbox" name="instagram" defaultChecked className="w-4 h-4 accent-[#0f6b53]" />
                Instagram
              </label>
              <label className="flex items-center gap-1.5">
                <input type="checkbox" name="facebook" className="w-4 h-4 accent-[#0f6b53]" />
                Facebook
              </label>
            </div>

            <div className="flex gap-3 items-center flex-wrap">
              <button
                name="mode"
                value="maintenant"
                className="bg-[#0f6b53] text-white rounded-lg px-4 py-2 text-sm font-semibold hover:opacity-90"
              >
                {video ? "Envoyer maintenant" : "Publier tout de suite"}
              </button>
              <span className="text-sm text-gray-400">ou</span>
              <input
                type="datetime-local"
                name="quand"
                defaultValue={defautQuand}
                className="border border-gray-300 rounded-lg px-2 py-1.5 text-sm"
              />
              <button
                name="mode"
                value="plus-tard"
                className="border border-[#0f6b53] text-[#0f6b53] rounded-lg px-4 py-2 text-sm font-semibold hover:bg-[#e5f2ee]"
              >
                Programmer
              </button>
            </div>
            <p className="text-[11px] text-gray-400">
              {video
                ? "Instagram doit préparer la vidéo avant de la publier : un Reel ne part jamais dans la seconde, comptez quelques minutes. Suivez-le depuis le Journal."
                : "Un envoi programmé reste annulable depuis le Journal jusqu'à l'heure choisie."}
            </p>
          </form>
        )}
      </div>

      <div className="bg-white border border-gray-200 rounded-xl p-4 md:sticky md:top-4">
        <span className="text-[11px] font-bold uppercase tracking-wide text-gray-500">Aperçu</span>
        {url && video ? (
          <video src={url} controls playsInline className="w-full rounded-lg border border-gray-200 mt-3" />
        ) : url ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={url} alt="Votre visuel importé" className="w-full rounded-lg border border-gray-200 mt-3" />
        ) : (
          <div className="mt-3 aspect-[9/16] rounded-lg border-2 border-dashed border-gray-200 grid place-items-center text-xs text-gray-400 px-6 text-center">
            Votre image ou votre vidéo apparaîtra ici, exactement comme elle partira.
          </div>
        )}
        <p className="text-[11px] text-gray-400 mt-3 leading-relaxed">
          Le fichier est publié tel quel : vérifiez la date, les prix et l&apos;orthographe avant d&apos;envoyer.
        </p>
      </div>
    </div>
  );
}
