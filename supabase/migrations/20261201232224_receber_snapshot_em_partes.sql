create table cimento_migration.upload_parts (
  snapshot_sha256 text not null check (snapshot_sha256 ~ '^[0-9a-f]{64}$'),
  ordinal integer not null check (ordinal >= 0),
  content_base64 text not null,
  primary key (snapshot_sha256, ordinal)
);
alter table cimento_migration.upload_parts enable row level security;
revoke all on cimento_migration.upload_parts from public, anon, authenticated, service_role;
