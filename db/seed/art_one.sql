-- Art One Translations: service pages and fixed keyword watchlist (from the monthly report skill).
-- Safe to re-run.
with p as (select id from properties where domain = 'artonetranslations.com' and active
           order by (gsc_site_url is not null) desc limit 1)
insert into service_pages (property_id, path, label, sort)
select p.id, v.path, v.label, v.sort from p, (values
  ('/services/elearning-localization/',          'eLearning localization',        1),
  ('/services/software-localization/',           'Software localization',         2),
  ('/services/technical-engineering-translation/', 'Technical & engineering',     3),
  ('/services/translation-for-nonprofits/',      'Translation for nonprofits',    4),
  ('/services/website-localization/',            'Website localization',          5)
) v(path, label, sort)
on conflict (property_id, path) do update set label = excluded.label, sort = excluded.sort;

with p as (select id from properties where domain = 'artonetranslations.com' and active
           order by (gsc_site_url is not null) desc limit 1)
insert into watchlist_keywords (property_id, keyword, owning_page, kind, sort)
select p.id, v.k, v.page, v.kind, v.sort from p, (values
  ('technical translation services',        '/services/technical-engineering-translation/', 'Win to defend',            1),
  ('software localization',                 '/services/software-localization/',             'Commercial priority',      2),
  ('elearning localization',                '/services/elearning-localization/',            'Commercial priority',      3),
  ('website localization',                  '/services/website-localization/',              'Commercial priority',      4),
  ('translation services for nonprofits',   '/services/translation-for-nonprofits/',        'Commercial priority',      5),
  ('ngo translation services canada',       '/services/translation-for-nonprofits/',        'Realistic long-tail',      6),
  ('translation for charities canada',      '/services/translation-for-nonprofits/',        'Realistic long-tail',      7),
  ('translation services vancouver',        '/',                                            'Head term, long-horizon',  8),
  ('translation services canada',           '/',                                            'Head term, long-horizon',  9),
  ('document translation services canada',  '/services/',                                   'Commercial cluster',      10)
) v(k, page, kind, sort)
on conflict (property_id, keyword) do update set owning_page = excluded.owning_page, kind = excluded.kind, sort = excluded.sort;
