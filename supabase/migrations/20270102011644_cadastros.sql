-- Valida a operação antes de aplicar padrões da importação legada. Uma mesma
-- chave duas vezes no lote não pode virar silenciosamente "a última vence".
create function cimento_core.validar_cadastros(p_estado jsonb, p_chaves text[], p_unitarios text[])
returns void language plpgsql set search_path = '' as $$
declare
  chave text;
  cliente jsonb;
  documento text;
  anteriores jsonb := '[]';
begin
  foreach chave in array array['drivers','salespeople','paymentMethods','paymentTerms'] loop
    if not (chave = any(p_chaves)) then continue; end if;
    if exists (
      select from jsonb_array_elements(p_estado->chave) x
      where jsonb_typeof(x) <> 'string' or (x #>> '{}') !~ '[^[:space:]]'
        or cimento_core.normalize_key(x #>> '{}') = ''
    ) then
      raise sqlstate '22023' using message = 'Cada item do catálogo deve ter um nome.';
    end if;
    if exists (
      select from jsonb_array_elements_text(p_estado->chave) x
      group by cimento_core.normalize_key(x) having count(*) > 1
    ) then
      raise sqlstate '22023' using message = 'Item repetido no catálogo.';
    end if;
  end loop;

  if not ('customers' = any(p_chaves)) then return; end if;
  if exists (
    select from jsonb_array_elements(p_estado->'customers') x
    group by coalesce(nullif(cimento_core.clean_digits(x->>'document'), ''),
      'nome:' || cimento_core.normalize_key(x->>'name'))
    having count(*) > 1
  ) then
    raise sqlstate '22023' using message = 'Cliente repetido no mesmo lote.';
  end if;

  -- As substituições e os patches posicionais também carregam registros
  -- históricos. Só o conteúdo idêntico ao persistido recebe a exceção.
  -- Upserts, inclusive os de uma linha, dispensam a leitura da coleção.
  if not ('customers' = any(p_unitarios)) then
    anteriores := cimento_core.projetar_dominio_relacional('customers');
  end if;
  for cliente in
    select value from jsonb_array_elements(p_estado->'customers')
    except select value from jsonb_array_elements(anteriores)
  loop
    if jsonb_typeof(cliente->'name') is distinct from 'string'
       or cliente->>'name' !~ '[^[:space:]]' then
      raise sqlstate '22023' using message = 'Informe o nome do cliente.';
    end if;
    documento := coalesce(cliente->>'document', '');
    if jsonb_typeof(cliente->'document') not in ('string','number')
       or documento ~ '[^0-9./[:space:]-]' or documento ~ '^[[:space:]]*-'
       or length(cimento_core.clean_digits(documento)) not in (11,14) then
      raise sqlstate '22023' using message = 'Informe um CPF com 11 ou CNPJ com 14 dígitos.';
    end if;
    if cimento_core.legacy_customer_deleted(cliente,p_estado) then
      raise sqlstate '22023' using message = 'Remova a marca de exclusão antes de recadastrar o cliente.';
    end if;
    if jsonb_typeof(cliente->'payment') not in ('string','null')
       or jsonb_typeof(cliente->'paymentTerm') not in ('string','null')
       or (cliente->>'paymentTerm' ~ '[^[:space:]]' and
           coalesce(cliente->>'payment','') !~ '[^[:space:]]') then
      raise sqlstate '22023' using message = 'Informe a forma de pagamento para o prazo do cliente.';
    end if;
    if jsonb_typeof(cliente->'lastPrices') not in ('object','null') then
      raise sqlstate '22023' using message = 'Histórico de preços inválido.';
    end if;
    if jsonb_typeof(cliente->'lastPrices') = 'object' and exists (
      select from jsonb_each(cliente->'lastPrices')
      where key !~ '[^[:space:]]' or jsonb_typeof(value) not in ('string','number')
        or cimento_core.safe_numeric(value #>> '{}', -1) < 0
    ) then
      raise sqlstate '22023' using message = 'Informe o produto e um preço não negativo.';
    end if;
  end loop;
end $$;

revoke all on function cimento_core.validar_cadastros(jsonb,text[],text[])
  from public,anon,authenticated,service_role;
grant execute on function cimento_core.validar_cadastros(jsonb,text[],text[]) to cimento_api;

-- Mesmo caminho para cimento_save e cimento_api_save, sob o bloqueio de revisão.
do $migration$
declare
  corpo text := pg_get_functiondef('cimento_core.aplicar_operacao(text[],jsonb,text[],bigint)'::regprocedure);
  alvo text := 'perform cimento_core.validar_documentos(p_raw_state,p_keys);';
begin
  if strpos(corpo,alvo)=0 then raise exception 'Contrato de validação alterado.'; end if;
  execute replace(corpo,alvo,$sql$perform cimento_core.validar_cadastros(p_raw_state,p_keys,p_unitarios);
  $sql$ || alvo);
end $migration$;
