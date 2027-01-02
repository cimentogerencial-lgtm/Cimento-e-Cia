-- Etapa E.3: Invalidação auditável de cotações para saneamento de métricas e antiduplicidade.
alter policy rls_update on cimento_core.pesquisas_preco
  using (
    (select cimento_app.rls_allowed('admin', ''))
    or ((select cimento_app.acesso_comercial()) and criado_por_auth_id = (select cimento_app.rls_uid()))
  )
  with check (
    (select cimento_app.rls_allowed('admin', ''))
    or ((select cimento_app.acesso_comercial()) and criado_por_auth_id = (select cimento_app.rls_uid()))
  );

create function cimento_core.invalidar_pesquisa(p_pesquisa_id uuid) returns jsonb
language plpgsql set search_path = '' as $$
declare
  v_id uuid;
begin
  if not cimento_app.acesso_comercial() then
    raise insufficient_privilege using message = 'Acesso ao módulo Comercial não liberado.';
  end if;
  if p_pesquisa_id is null then
    raise sqlstate '22023' using message = 'Informe a pesquisa a invalidar.';
  end if;

  update cimento_core.pesquisas_preco
  set status_validacao = 'invalidada'
  where id = p_pesquisa_id
    and status_validacao = 'valida'
    and (
      cimento_app.rls_allowed('admin', '')
      or criado_por_auth_id = cimento_app.rls_uid()
    )
  returning id into v_id;

  if v_id is null then
    if exists (select 1 from cimento_core.pesquisas_preco where id = p_pesquisa_id) then
      raise insufficient_privilege using message = 'Sem permissão ou cotação já invalidada.';
    end if;
    raise sqlstate '22023' using message = 'Pesquisa de preço não encontrada.';
  end if;

  return jsonb_build_object('id', v_id, 'status', 'invalidada');
end $$;

revoke all on function cimento_core.invalidar_pesquisa(uuid)
  from public, anon, authenticated, service_role;
grant execute on function cimento_core.invalidar_pesquisa(uuid) to cimento_api;

do $migration$
declare
  original text := pg_get_functiondef('cimento_app.cimento_comercial(text,jsonb)'::regprocedure);
  alvo text := 'when ''concorrentes'' then return cimento_core.cadastrar_concorrente(p_dados->>''nome'');';
  novo text;
begin
  if strpos(original, alvo) = 0 then
    raise exception 'Contrato de cimento_comercial alterado.';
  end if;
  novo := replace(
    original,
    alvo,
    alvo || E'\n  when ''invalidar'' then return cimento_core.invalidar_pesquisa((p_dados->>''id'')::uuid);'
  );
  execute novo;
end $migration$;
