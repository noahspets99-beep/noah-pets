-- Private reconciliation snapshot. Do not add this schema to the Data API.
create schema if not exists noah_import;
revoke all on schema noah_import from public, anon, authenticated;
create table if not exists noah_import.documents (
  collection text not null,
  document_id text not null check (length(document_id) > 0),
  source_cells jsonb not null check (jsonb_typeof(source_cells) = 'object'),
  payload jsonb not null check (jsonb_typeof(payload) = 'object'),
  primary key (collection, document_id)
);
alter table noah_import.documents enable row level security;
revoke all on noah_import.documents from public, anon, authenticated;
