-- 0019 : publier des Reels, pas seulement des images.
--
-- Instagram met de trente secondes à plusieurs minutes à préparer une vidéo,
-- alors qu'une fonction Vercel est coupée à soixante secondes. La publication
-- se fait donc en deux temps : un passage crée le conteneur chez Meta et note
-- son identifiant, un passage suivant constate qu'il est prêt et publie.
-- D'où un statut intermédiaire et une colonne pour retenir le conteneur.
--
-- Facebook n'a pas besoin de ce détour : sa session d'envoi se termine en un
-- seul passage, la préparation se poursuit de leur côté.
--
-- Additif : le statut s'élargit, les colonnes sont nullables, et le code en
-- place n'écrit jamais 'preparing' ni ne lit ces colonnes.

alter table story_jobs drop constraint if exists story_jobs_status_check;
alter table story_jobs add constraint story_jobs_status_check
  check (status in ('scheduled', 'publishing', 'preparing', 'cancelled', 'published', 'failed'));

-- Conteneur Instagram en cours de préparation, à publier quand il sera prêt.
alter table story_jobs add column if not exists ig_container_id text;
-- Heure de création du conteneur : sert à abandonner une préparation qui s'éternise.
alter table story_jobs add column if not exists prepared_at timestamptz;
