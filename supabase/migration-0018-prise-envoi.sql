-- 0018 : distinguer un envoi en cours d'un envoi en attente.
--
-- La route de publication lisait les envois en attente, publiait, puis marquait
-- le résultat. Rien n'empêchait deux exécutions simultanées de prendre le même
-- envoi et de le publier deux fois — irréversible sur Instagram. Elle bascule
-- désormais chaque envoi de 'scheduled' à 'publishing' par un update conditionnel
-- avant de publier : seul le premier passage l'obtient.
--
-- Élargissement seul : aucune ligne existante ne devient invalide, et le code en
-- place continue de fonctionner puisqu'il n'écrit jamais 'publishing'.

alter table story_jobs drop constraint if exists story_jobs_status_check;
alter table story_jobs add constraint story_jobs_status_check
  check (status in ('scheduled', 'publishing', 'cancelled', 'published', 'failed'));

-- Heure de prise : sert à repérer un envoi resté en cours parce que le processus
-- est mort en route. Nullable, sans valeur par défaut, jamais lue par l'ancien code.
alter table story_jobs add column if not exists claimed_at timestamptz;
