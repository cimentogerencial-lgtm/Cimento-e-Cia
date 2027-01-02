-- Evita chamar cimento_api_load (que projeta o estado operacional inteiro para admins)
-- ao abrir a aba Comercial, retornando perfil e revisão diretamente no catálogo comercial.
do $migration$
declare
  original text := pg_get_functiondef('cimento_app.cimento_comercial(text,jsonb)'::regprocedure);
  alvo text := '''pracas'',(select jsonb_agg(jsonb_build_object(''vendedor'',vendedor_id,''cidade'',cidade_id)) from cimento_core.vendedor_cidades)';
  novo text;
begin
  if strpos(original, alvo) = 0 then
    raise exception 'Contrato de cimento_comercial alterado.';
  end if;
  novo := replace(
    original,
    alvo,
    alvo || E',\n      ''perfil'',cimento_app.profile_json(membro),\n      ''revisao'',case when cimento_app.rls_allowed(''read'','''') then coalesce((select revision from cimento_app.workspace where id),0) else 0 end'
  );
  execute novo;
end $migration$;
