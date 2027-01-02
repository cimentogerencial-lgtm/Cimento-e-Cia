-- Etapa E.2: Cadastro rápido e normalizado de concorrentes/fornecedores no módulo Comercial.
create function cimento_core.cadastrar_concorrente(p_nome text) returns jsonb
language plpgsql set search_path = '' as $$
declare
  uid_atual uuid := cimento_app.rls_uid();
  v_nome text := btrim(regexp_replace(coalesce(p_nome, ''), '[[:space:]]+', ' ', 'g'));
  v_norm text := cimento_core.normalize_key(v_nome);
  v_id uuid;
  v_nome_salvo text;
  v_ativo boolean;
  v_existente boolean := true;
begin
  if not cimento_app.acesso_comercial() then
    raise insufficient_privilege using message = 'Acesso ao módulo Comercial não liberado.';
  end if;
  if v_nome = '' or v_norm = '' or length(v_nome) > 150 then
    raise sqlstate '22023' using message = 'Informe o nome do concorrente ou fornecedor (até 150 caracteres).';
  end if;

  select id, nome, ativo
    into v_id, v_nome_salvo, v_ativo
  from cimento_core.concorrentes
  where nome_normalizado = v_norm;

  if v_id is null then
    insert into cimento_core.concorrentes (nome, nome_normalizado, criado_por_auth_id)
    values (v_nome, v_norm, uid_atual)
    on conflict (nome_normalizado) do nothing
    returning id, nome into v_id, v_nome_salvo;

    if v_id is not null then
      v_ativo := true;
      v_existente := false;
    else
      select id, nome, ativo
        into v_id, v_nome_salvo, v_ativo
      from cimento_core.concorrentes
      where nome_normalizado = v_norm;
    end if;
  end if;

  if v_id is null or not v_ativo then
    raise sqlstate '22023' using message = 'Concorrente inativo no catálogo.';
  end if;

  return jsonb_build_object('id', v_id, 'nome', v_nome_salvo, 'existente', v_existente);
end $$;

revoke all on function cimento_core.cadastrar_concorrente(text)
  from public, anon, authenticated, service_role;
grant execute on function cimento_core.cadastrar_concorrente(text) to cimento_api;

do $migration$
declare
  original text := pg_get_functiondef('cimento_app.cimento_comercial(text,jsonb)'::regprocedure);
  alvo text := 'when ''visitas'' then return cimento_core.registrar_visita(p_dados);';
  novo text;
begin
  if strpos(original, alvo) = 0 then
    raise exception 'Contrato de cimento_comercial alterado.';
  end if;
  novo := replace(
    original,
    alvo,
    alvo || E'\n  when ''concorrentes'' then return cimento_core.cadastrar_concorrente(p_dados->>''nome'');'
  );
  execute novo;
end $migration$;
