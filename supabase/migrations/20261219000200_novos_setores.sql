-- Novos setores: Construção Civil, Comércio, Transporte e Telecomunicações (com cores, ícones, órgãos,
-- tipos de licença, perfil de licenciamento e CNAEs típicos). Só acrescenta: nada existente é alterado.
-- Os mesmos itens estão em src/data/catalog-seed.ts (seed.sql); "on conflict do nothing" evita duplicar.

alter table public.sectors drop constraint sectors_color_check;
alter table public.sectors add constraint sectors_color_check check (color in ('orange', 'green', 'purple', 'blue', 'pink', 'amber', 'lime', 'indigo', 'cyan', 'slate'));
alter table public.sectors drop constraint sectors_icon_check;
alter table public.sectors add constraint sectors_icon_check check (icon in ('utensils', 'stethoscope', 'scale', 'factory', 'paw', 'hardhat', 'basket', 'truck', 'tower', 'store'));

insert into public.integration_providers (code, name, short_name, agency, status) values
  ('crea', 'CREA', 'CREA', 'Conselho Regional de Engenharia e Agronomia', 'pendente'),
  ('antt', 'ANTT', 'ANTT', 'Agência Nacional de Transportes Terrestres', 'pendente'),
  ('anatel', 'Anatel', 'Anatel', 'Agência Nacional de Telecomunicações', 'pendente')
on conflict (code) do nothing;

insert into public.sectors (slug, name, color, icon, cover_image_url, sort_order) values
  ('construcao-civil', 'Construção Civil', 'amber', 'hardhat', '/sectors/construcao-civil.webp', 6),
  ('comercio', 'Comércio', 'lime', 'basket', '/sectors/comercio.webp', 7),
  ('transporte', 'Transporte', 'indigo', 'truck', '/sectors/transporte.webp', 8),
  ('telecomunicacoes', 'Telecomunicações', 'cyan', 'tower', '/sectors/telecomunicacoes.webp', 9)
on conflict (slug) do nothing;

insert into public.license_types (code, name, short_name, agency, agency_scope, default_provider_code, has_expiration, sort_order) values
  ('crea', 'Registro no CREA', 'CREA', 'CREA-PI', 'conselho', 'crea', true, 12),
  ('antt', 'Registro na ANTT (RNTRC)', 'ANTT', 'ANTT', 'federal', 'antt', true, 13),
  ('anatel', 'Autorização da Anatel', 'Anatel', 'Anatel', 'federal', 'anatel', false, 14)
on conflict (code) do nothing;

insert into public.sector_license_rules (sector_id, license_type_id, default_applicability, show_in_table, sort_order, notes)
select s.id, t.id, v.applicability::public.license_applicability, v.show_in_table, v.sort_order, v.notes
from (values
  ('construcao-civil', 'alvara', 'aplicavel', true, 31, null),
  ('construcao-civil', 'bombeiros', 'aplicavel', true, 32, null),
  ('construcao-civil', 'crea', 'aplicavel', true, 33, 'Registro da empresa no conselho (ou no CAU, quando for de arquitetura).'),
  ('construcao-civil', 'ambiental', 'em_analise', true, 34, 'Depende do porte da obra e da atividade.'),
  ('construcao-civil', 'acessibilidade', 'em_analise', true, 35, 'Confirmar a exigência municipal conforme o imóvel e a atividade.'),
  ('construcao-civil', 'responsavel_tecnico', 'aplicavel', false, 36, null),
  ('comercio', 'alvara', 'aplicavel', true, 37, null),
  ('comercio', 'vigilancia', 'em_analise', true, 38, 'Quando vender alimentos, medicamentos, cosméticos ou produtos de saúde.'),
  ('comercio', 'bombeiros', 'aplicavel', true, 39, null),
  ('comercio', 'ambiental', 'em_analise', true, 40, 'Depende da atividade e do porte.'),
  ('comercio', 'acessibilidade', 'em_analise', true, 41, 'Confirmar a exigência municipal conforme o imóvel e a atividade.'),
  ('transporte', 'alvara', 'aplicavel', true, 42, null),
  ('transporte', 'bombeiros', 'aplicavel', true, 43, null),
  ('transporte', 'antt', 'aplicavel', true, 44, 'Transporte rodoviário remunerado de cargas (RNTRC).'),
  ('transporte', 'ambiental', 'em_analise', true, 45, 'Quando houver garagem, oficina, lavagem ou transporte de produtos perigosos.'),
  ('transporte', 'acessibilidade', 'em_analise', true, 46, 'Confirmar a exigência municipal conforme o imóvel e a atividade.'),
  ('telecomunicacoes', 'alvara', 'aplicavel', true, 47, null),
  ('telecomunicacoes', 'bombeiros', 'aplicavel', true, 48, null),
  ('telecomunicacoes', 'anatel', 'aplicavel', true, 49, 'Autorização do serviço prestado (ex.: SCM, internet).'),
  ('telecomunicacoes', 'ambiental', 'em_analise', true, 50, 'Quando houver torres ou estações rádio base (ERB).'),
  ('telecomunicacoes', 'acessibilidade', 'em_analise', true, 51, 'Confirmar a exigência municipal conforme o imóvel e a atividade.')
) as v(sector, license, applicability, show_in_table, sort_order, notes)
join public.sectors s on s.slug = v.sector
join public.license_types t on t.code = v.license
on conflict (sector_id, license_type_id) do nothing;

insert into public.cnaes (code, description) values
  ('4120400', 'Construção de edifícios'),
  ('4321500', 'Instalação e manutenção elétrica'),
  ('4330499', 'Outras obras de acabamento da construção'),
  ('4711302', 'Comércio varejista de mercadorias em geral, com predominância de produtos alimentícios - supermercados'),
  ('4712100', 'Comércio varejista de mercadorias em geral, com predominância de produtos alimentícios - minimercados, mercearias e armazéns'),
  ('4744099', 'Comércio varejista de materiais de construção em geral'),
  ('4781400', 'Comércio varejista de artigos do vestuário e acessórios'),
  ('4930201', 'Transporte rodoviário de carga, exceto produtos perigosos e mudanças, municipal'),
  ('4930202', 'Transporte rodoviário de carga, exceto produtos perigosos e mudanças, intermunicipal, interestadual e internacional'),
  ('4929901', 'Transporte rodoviário coletivo de passageiros, sob regime de fretamento, municipal'),
  ('6110801', 'Serviços de telefonia fixa comutada - STFC'),
  ('6141800', 'Operadoras de televisão por assinatura por cabo'),
  ('6190601', 'Provedores de acesso às redes de comunicações')
on conflict (code) do nothing;

insert into public.cnae_sector_rules (cnae_id, sector_id, priority)
select c.id, s.id, 1
from (values
  ('4120400', 'construcao-civil'),
  ('4321500', 'construcao-civil'),
  ('4330499', 'construcao-civil'),
  ('4711302', 'comercio'),
  ('4712100', 'comercio'),
  ('4744099', 'comercio'),
  ('4781400', 'comercio'),
  ('4930201', 'transporte'),
  ('4930202', 'transporte'),
  ('4929901', 'transporte'),
  ('6110801', 'telecomunicacoes'),
  ('6141800', 'telecomunicacoes'),
  ('6190601', 'telecomunicacoes')
) as v(cnae, sector)
join public.cnaes c on c.code = v.cnae
join public.sectors s on s.slug = v.sector
on conflict (cnae_id, sector_id) do nothing;

insert into public.cnae_license_rules (cnae_id, license_type_id, applicability, notes)
select c.id, t.id, v.applicability::public.license_applicability, v.notes
from (values
  ('4711302', 'vigilancia', 'aplicavel', 'Comércio de alimentos.'),
  ('4712100', 'vigilancia', 'aplicavel', 'Comércio de alimentos.'),
  ('4929901', 'antt', 'em_analise', 'Fretamento municipal: confirmar o órgão competente (municipal, estadual ou ANTT).')
) as v(cnae, license, applicability, notes)
join public.cnaes c on c.code = v.cnae
join public.license_types t on t.code = v.license
on conflict (cnae_id, license_type_id) do nothing;
