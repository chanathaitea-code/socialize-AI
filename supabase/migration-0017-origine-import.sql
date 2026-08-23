-- 0017 : le journal accepte toutes les origines réellement écrites par le code.
-- La contrainte d'origine ne listait que 'manuel' et 'hebdo' ; le studio écrit
-- déjà 'gabarit', et l'import d'un visuel ajoute 'import'. On élargit la liste
-- sans rien supprimer : toutes les lignes existantes restent valides.

alter table story_jobs drop constraint if exists story_jobs_origin_check;
alter table story_jobs add constraint story_jobs_origin_check
  check (origin in ('manuel', 'hebdo', 'gabarit', 'import'));
