-- Executar como postgres no projeto de testes. Todas as alterações são revertidas.
begin;
select set_config('request.jwt.claim.sub', (
  select auth_id::text from cimento_app.members where active and administrator limit 1
), true);
set local role authenticated;

do $$
declare
  loaded jsonb;
  base_revision bigint;
  next_revision bigint;
  blocked boolean;
begin
  loaded := public.cimento_load();
  base_revision := (loaded->>'revision')::bigint;

  blocked := false;
  begin
    perform public.cimento_save(null, '{"stockLockDate":"2099-01-01"}'::jsonb);
  exception when invalid_parameter_value then blocked := true;
  end;
  assert blocked, 'Revisão nula deve ser rejeitada nas coleções';

  next_revision := public.cimento_save(base_revision,
    jsonb_build_object('stockLockDate', loaded->'state'->'stockLockDate'));
  assert next_revision = base_revision + 1, 'Gravação deve avançar revisão';

  blocked := false;
  begin
    perform public.cimento_save(base_revision, '{"stockLockDate":"2099-01-01"}'::jsonb);
  exception when serialization_failure then blocked := true;
  end;
  assert blocked, 'Segunda sessão com revisão antiga deve ser rejeitada';

  blocked := false;
  begin
    perform public.cimento_save_profiles('[]'::jsonb);
  exception when serialization_failure then blocked := true;
  end;
  assert blocked, 'Cliente antigo sem revisão não pode sobrescrever acessos';

  blocked := false;
  begin
    perform public.cimento_save_profiles('[]'::jsonb, base_revision);
  exception when serialization_failure then blocked := true;
  end;
  assert blocked, 'Revisão antiga deve ser rejeitada nos acessos';

  base_revision := public.cimento_save_profiles(
    loaded->'state'->'usersConfig', next_revision);
  assert base_revision = next_revision + 1, 'Gestão de usuários deve avançar revisão';

  blocked := false;
  begin
    perform public.cimento_save_profiles('[]'::jsonb, next_revision);
  exception when serialization_failure then blocked := true;
  end;
  assert blocked, 'Segundo administrador com revisão antiga deve ser rejeitado';

  loaded := public.cimento_load(base_revision);
  assert (loaded->>'unchanged')::boolean, 'Carga com revisão atual deve ser inalterada';
end $$;

reset role;
select 'Revisão nula, conflitos operacionais, conflitos de acessos e leitura incremental: OK' as resultado;
rollback;
