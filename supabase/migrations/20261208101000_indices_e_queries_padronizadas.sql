-- Etapa 2.2: Indexação estratégica (100% das FKs, filtros operacionais e agregações regionais)
-- e padronização de consultas SQL parametrizadas (sem N+1, preservando regras da main).

-- ============================================================================
-- 1. Índices de cobertura de chaves estrangeiras e filtros operacionais
-- ============================================================================

-- Territórios, cidades e vendedores
create index idx_cidades_regiao_preco_id
  on cimento_core.cidades (regiao_preco_id);
create index idx_cidades_uf_nome
  on cimento_core.cidades (uf, nome);

create index idx_vendedor_cidades_cidade_id
  on cimento_core.vendedor_cidades (cidade_id);
create index idx_vendedor_regioes_regiao_preco_id
  on cimento_core.vendedor_regioes (regiao_preco_id);

-- Regras de pagamento
create index idx_regras_pagamento_cidade_id
  on cimento_core.regras_pagamento (cidade_id);
create index idx_regras_pagamento_vendedor_id
  on cimento_core.regras_pagamento (vendedor_id);
create index idx_regras_pagamento_forma_pagamento_id
  on cimento_core.regras_pagamento (forma_pagamento_id);
create index idx_regras_pagamento_prazo_pagamento_id
  on cimento_core.regras_pagamento (prazo_pagamento_id);

-- Produtos e saldos
create index idx_produtos_marca_id
  on cimento_core.produtos (marca_id);
create index idx_produtos_nome_normalizado
  on cimento_core.produtos (nome_normalizado);

create index idx_estoque_saldos_unidade_estoque_id
  on cimento_core.estoque_saldos (unidade_estoque_id);

-- Clientes e últimos preços
create index idx_clientes_documento
  on cimento_core.clientes (documento)
  where documento <> '';
create index idx_clientes_nome_normalizado
  on cimento_core.clientes (nome_normalizado);
create index idx_clientes_cidade_id
  on cimento_core.clientes (cidade_id);
create index idx_clientes_vendedor_id
  on cimento_core.clientes (vendedor_id);
create index idx_clientes_forma_pagamento_id
  on cimento_core.clientes (forma_pagamento_id);

create index idx_cliente_ultimos_precos_produto_id
  on cimento_core.cliente_ultimos_precos (produto_id);

-- Fretes e notas fiscais
create index idx_tabelas_frete_cidade_id
  on cimento_core.tabelas_frete (cidade_id);

create index idx_notas_fiscais_unidade_destino_id
  on cimento_core.notas_fiscais (unidade_destino_id);
create index idx_notas_fiscais_data_emissao_numero
  on cimento_core.notas_fiscais (data_emissao desc, numero desc);

-- Entradas de estoque e alocações
create index idx_entradas_estoque_nota_fiscal_id
  on cimento_core.entradas_estoque (nota_fiscal_id);
create index idx_entradas_estoque_produto_data
  on cimento_core.entradas_estoque (produto_id, data_entrada desc);
create index idx_entradas_estoque_unidade_data
  on cimento_core.entradas_estoque (unidade_estoque_id, data_entrada desc);
create index idx_entradas_estoque_distribuicao_data
  on cimento_core.entradas_estoque (distribuicao_iniciada, data_entrada desc);

create index idx_alocacoes_entrada_entrada_tipo
  on cimento_core.alocacoes_entrada (entrada_estoque_id, tipo);
create index idx_alocacoes_entrada_pedido_id
  on cimento_core.alocacoes_entrada (pedido_id);
create index idx_alocacoes_entrada_unidade_estoque_id
  on cimento_core.alocacoes_entrada (unidade_estoque_id);

-- Pedidos e itens
create index idx_pedidos_data_status_entrega
  on cimento_core.pedidos (data_pedido desc, status_entrega);
create index idx_pedidos_cliente_data
  on cimento_core.pedidos (cliente_id, data_pedido desc);
create index idx_pedidos_cidade_data
  on cimento_core.pedidos (cidade_id, data_pedido desc);
create index idx_pedidos_vendedor_data
  on cimento_core.pedidos (vendedor_id, data_pedido desc);
create index idx_pedidos_unidade_status
  on cimento_core.pedidos (unidade_estoque_id, status_entrega);
create index idx_pedidos_forma_pagamento_id
  on cimento_core.pedidos (forma_pagamento_id);
create index idx_pedidos_entrada_origem_id
  on cimento_core.pedidos (entrada_origem_id);
create index idx_pedidos_carga_direta_data
  on cimento_core.pedidos (carga_direta, data_pedido desc);
create index idx_pedidos_data_painel_slot
  on cimento_core.pedidos (data_painel, slot_carga_diaria)
  where data_painel is not null;

create index idx_pedido_itens_produto_pedido
  on cimento_core.pedido_itens (produto_id, pedido_id);
create index idx_pedido_itens_unidade_estoque_id
  on cimento_core.pedido_itens (unidade_estoque_id);
create index idx_pedido_itens_entrada_origem_id
  on cimento_core.pedido_itens (entrada_origem_id);

-- Notas x Pedidos e Movimentações
create index idx_nota_fiscal_pedidos_pedido_id
  on cimento_core.nota_fiscal_pedidos (pedido_id);

create index idx_movimentacoes_estoque_produto_data
  on cimento_core.movimentacoes_estoque (produto_id, data_movimento desc);
create index idx_movimentacoes_estoque_unidade_data
  on cimento_core.movimentacoes_estoque (unidade_estoque_id, data_movimento desc);
create index idx_movimentacoes_estoque_pedido_id
  on cimento_core.movimentacoes_estoque (pedido_id);
create index idx_movimentacoes_estoque_entrada_id
  on cimento_core.movimentacoes_estoque (entrada_estoque_id);

-- Recebíveis
create index idx_recebiveis_pedido_id
  on cimento_core.recebiveis (pedido_id);
create index idx_recebiveis_status_vencimento
  on cimento_core.recebiveis (status, data_vencimento);
create index idx_recebiveis_cliente_status
  on cimento_core.recebiveis (cliente_id, status);
create index idx_recebiveis_vendedor_vencimento
  on cimento_core.recebiveis (vendedor_id, data_vencimento);
create index idx_recebiveis_forma_pagamento_id
  on cimento_core.recebiveis (forma_pagamento_id);
create index idx_recebiveis_conta_financeira_id
  on cimento_core.recebiveis (conta_financeira_id);

-- ============================================================================
-- 2. Índices estratégicos do Aditivo Comercial (Visitas & Pesquisas de Preço)
-- ============================================================================

create index idx_concorrentes_criado_por_auth_id
  on cimento_core.concorrentes (criado_por_auth_id);

create index idx_visitas_comerciais_cliente_data
  on cimento_core.visitas_comerciais (cliente_id, data_visita desc);
create index idx_visitas_comerciais_vendedor_data
  on cimento_core.visitas_comerciais (vendedor_id, data_visita desc);
create index idx_visitas_comerciais_cidade_data
  on cimento_core.visitas_comerciais (cidade_id, data_visita desc);
create index idx_visitas_comerciais_criado_por_auth_id
  on cimento_core.visitas_comerciais (criado_por_auth_id);

create index idx_pesquisas_preco_visita_id
  on cimento_core.pesquisas_preco (visita_id);
create index idx_pesquisas_preco_cliente_data
  on cimento_core.pesquisas_preco (cliente_id, data_pesquisa desc);
create index idx_pesquisas_preco_vendedor_data
  on cimento_core.pesquisas_preco (vendedor_id, data_pesquisa desc);
create index idx_pesquisas_preco_cidade_produto_marca_data
  on cimento_core.pesquisas_preco (cidade_id, produto_id, marca_id, data_pesquisa desc);
create index idx_pesquisas_preco_produto_data
  on cimento_core.pesquisas_preco (produto_id, data_pesquisa desc);
create index idx_pesquisas_preco_marca_data
  on cimento_core.pesquisas_preco (marca_id, data_pesquisa desc);
create index idx_pesquisas_preco_concorrente_data
  on cimento_core.pesquisas_preco (concorrente_id, data_pesquisa desc);
create index idx_pesquisas_preco_criado_por_auth_id
  on cimento_core.pesquisas_preco (criado_por_auth_id);

-- Índice parcial voltado à agregação analítica regional (apenas cotações válidas).
create index idx_pesquisas_preco_validas_agregacao
  on cimento_core.pesquisas_preco (data_pesquisa, cidade_id, marca_id, produto_id)
  include (preco_coletado, volume_amostral, vendedor_id)
  where status_validacao = 'valida';

create index idx_migracoes_relacionais_log_lote_id
  on cimento_core.migracoes_relacionais_log (lote_origem_id);

-- ============================================================================
-- 3. Consultas SQL parametrizadas padronizadas (zero N+1, paridade com a main)
-- ============================================================================

-- 3.1 Relatório de pedidos (equivalente relacional de projectReportOrders em relatorios/consultas.js).
create function cimento_core.consultar_pedidos_relatorio(
  p_produto text default null,
  p_data_inicio date default null,
  p_data_fim date default null,
  p_vendedor_id uuid default null,
  p_status_entrega text default null,
  p_limite integer default 500,
  p_offset integer default 0
)
returns table (
  pedido_id uuid,
  codigo text,
  data_pedido date,
  cliente_nome text,
  cliente_documento text,
  cidade_nome text,
  vendedor_nome text,
  status_entrega text,
  status_financeiro text,
  carga_direta boolean,
  pedido_retira boolean,
  tipo_frete text,
  report_qty numeric(14, 4),
  report_value numeric(12, 2),
  itens_count bigint
)
language sql
stable
set search_path = ''
as $$
  with filtro as (
    select nullif(cimento_core.normalize_key(p_produto), '') as produto_key
  ),
  itens_filtrados as (
    select
      pi.pedido_id,
      count(*) as itens_count,
      coalesce(sum(pi.quantidade), 0)::numeric(14, 4) as soma_qty,
      coalesce(
        sum(
          case
            when pi.valor_total > 0 then pi.valor_total
            else round((pi.quantidade * pi.preco_unitario)::numeric, 2)
          end
        ),
        0
      )::numeric(12, 2) as soma_val
    from cimento_core.pedido_itens pi
    cross join filtro f
    where f.produto_key is null
       or cimento_core.normalize_key(pi.produto_nome) = f.produto_key
    group by pi.pedido_id
  )
  select
    p.id as pedido_id,
    p.codigo,
    p.data_pedido,
    p.cliente_nome,
    p.cliente_documento,
    coalesce(c.nome, cl.cidade_nome, 'NAO INFORMADO') as cidade_nome,
    p.vendedor_nome,
    p.status_entrega,
    p.status_financeiro,
    p.carga_direta,
    p.pedido_retira,
    p.tipo_frete,
    case
      when f.produto_key is not null then coalesce(it.soma_qty, 0)::numeric(14, 4)
      else p.quantidade_total
    end as report_qty,
    case
      when f.produto_key is not null then coalesce(it.soma_val, 0)::numeric(12, 2)
      else p.valor_total
    end as report_value,
    coalesce(it.itens_count, 0) as itens_count
  from cimento_core.pedidos p
  cross join filtro f
  left join itens_filtrados it on it.pedido_id = p.id
  left join cimento_core.clientes cl on cl.id = p.cliente_id
  left join cimento_core.cidades c on c.id = coalesce(p.cidade_id, cl.cidade_id)
  where (p_data_inicio is null or p.data_pedido >= p_data_inicio)
    and (p_data_fim is null or p.data_pedido <= p_data_fim)
    and (p_vendedor_id is null or p.vendedor_id = p_vendedor_id)
    and (p_status_entrega is null or p.status_entrega = p_status_entrega)
    and (f.produto_key is null or it.pedido_id is not null)
  order by p.data_pedido desc, p.codigo desc
  limit greatest(coalesce(p_limite, 500), 1)
  offset greatest(coalesce(p_offset, 0), 0)
$$;

-- 3.2 Média ponderada de vendas por cidade e produto (equivalente de weightedAverageSummaryRows).
-- Preserva integralmente a regra da main: exclui pedidos retira (pedido_retira = true)
-- e junta a tabela de frete em consulta única (sem N+1).
create function cimento_core.consultar_media_ponderada_vendas(
  p_cidade text default null,
  p_produtos text[] default null,
  p_data_inicio date default null,
  p_data_fim date default null
)
returns table (
  cidade text,
  produto text,
  quantidade_total numeric(14, 4),
  valor_total numeric(12, 2),
  media_ponderada numeric(14, 4),
  frete numeric(12, 2)
)
language sql
stable
set search_path = ''
as $$
  with filtros as (
    select
      nullif(cimento_core.normalize_key(p_cidade), '') as cidade_key,
      case
        when p_produtos is null or cardinality(p_produtos) = 0 then null::text[]
        else array(
          select distinct cimento_core.normalize_key(elem)
          from unnest(p_produtos) as elem
          where cimento_core.normalize_key(elem) <> ''
        )
      end as produto_keys
  ),
  base as (
    select
      coalesce(nullif(btrim(c.nome), ''), nullif(btrim(cl.cidade_nome), ''), 'NAO INFORMADO') as cidade_label,
      cimento_core.normalize_key(
        coalesce(nullif(btrim(c.nome), ''), nullif(btrim(cl.cidade_nome), ''), 'NAO INFORMADO')
      ) as cidade_norm,
      coalesce(nullif(btrim(pi.produto_nome), ''), nullif(btrim(p.produto_resumo), ''), '-') as produto_label,
      cimento_core.normalize_key(
        coalesce(nullif(btrim(pi.produto_nome), ''), nullif(btrim(p.produto_resumo), ''), '-')
      ) as produto_norm,
      pi.quantidade,
      case
        when pi.valor_total > 0 then pi.valor_total
        else round((pi.quantidade * pi.preco_unitario)::numeric, 2)
      end as linha_valor,
      coalesce(tf.valor, 0)::numeric(12, 2) as frete_valor
    from cimento_core.pedidos p
    join cimento_core.pedido_itens pi on pi.pedido_id = p.id
    left join cimento_core.clientes cl on cl.id = p.cliente_id
    left join cimento_core.cidades c on c.id = coalesce(p.cidade_id, cl.cidade_id)
    left join cimento_core.tabelas_frete tf
      on tf.tipo = p.tipo_frete
     and tf.cidade_normalizada = cimento_core.normalize_key(
       coalesce(nullif(btrim(c.nome), ''), nullif(btrim(cl.cidade_nome), ''), 'NAO INFORMADO')
     )
    where p.pedido_retira is not true
      and pi.quantidade > 0
      and (p_data_inicio is null or p.data_pedido >= p_data_inicio)
      and (p_data_fim is null or p.data_pedido <= p_data_fim)
  )
  select
    min(b.cidade_label) as cidade,
    min(b.produto_label) as produto,
    sum(b.quantidade)::numeric(14, 4) as quantidade_total,
    sum(b.linha_valor)::numeric(12, 2) as valor_total,
    round(
      (sum(b.linha_valor) / nullif(sum(b.quantidade), 0))::numeric,
      4
    )::numeric(14, 4) as media_ponderada,
    max(b.frete_valor)::numeric(12, 2) as frete
  from base b
  cross join filtros f
  where (f.cidade_key is null or strpos(b.cidade_norm, f.cidade_key) > 0)
    and (f.produto_keys is null or cardinality(f.produto_keys) = 0 or b.produto_norm = any(f.produto_keys))
  group by b.cidade_norm, b.produto_norm
  order by min(b.cidade_label), min(b.produto_label)
$$;

-- 3.3 Saldos de estoque por produto e unidade (consulta única sem N+1).
create function cimento_core.consultar_saldos_estoque(
  p_unidade_codigo text default null,
  p_produto_id uuid default null
)
returns table (
  produto_id uuid,
  codigo_legado text,
  produto_nome text,
  fabrica text,
  unidade_codigo text,
  unidade_nome text,
  quantidade numeric(14, 4),
  estoque_minimo numeric(14, 4),
  abaixo_minimo boolean
)
language sql
stable
set search_path = ''
as $$
  select
    pr.id as produto_id,
    pr.codigo_legado,
    pr.nome as produto_nome,
    pr.fabrica,
    u.codigo as unidade_codigo,
    u.nome as unidade_nome,
    es.quantidade,
    pr.estoque_minimo,
    (es.quantidade < pr.estoque_minimo) as abaixo_minimo
  from cimento_core.estoque_saldos es
  join cimento_core.produtos pr on pr.id = es.produto_id
  join cimento_core.unidades_estoque u on u.id = es.unidade_estoque_id
  where pr.ativo is true
    and (p_unidade_codigo is null or u.codigo = p_unidade_codigo)
    and (p_produto_id is null or pr.id = p_produto_id)
  order by pr.nome, u.codigo
$$;

-- 3.4 Resumo parametrizado de recebíveis com saldo em aberto exato.
create function cimento_core.consultar_recebiveis_resumo(
  p_status text default null,
  p_vendedor_id uuid default null,
  p_vencimento_inicio date default null,
  p_vencimento_fim date default null,
  p_limite integer default 500,
  p_offset integer default 0
)
returns table (
  recebivel_id uuid,
  codigo_legado text,
  pedido_codigo text,
  cliente_nome text,
  vendedor_nome text,
  forma_pagamento text,
  conta_financeira text,
  parcela text,
  data_vencimento date,
  valor numeric(12, 2),
  valor_pago numeric(12, 2),
  saldo_aberto numeric(12, 2),
  status text,
  status_faturamento text,
  data_pagamento date
)
language sql
stable
set search_path = ''
as $$
  select
    r.id as recebivel_id,
    r.codigo_legado,
    r.pedido_codigo,
    r.cliente_nome,
    r.vendedor_nome,
    coalesce(fp.nome, r.forma_pagamento_nome) as forma_pagamento,
    coalesce(cf.nome, '') as conta_financeira,
    r.parcela,
    r.data_vencimento,
    r.valor,
    r.valor_pago,
    greatest(0, r.valor - r.valor_pago)::numeric(12, 2) as saldo_aberto,
    r.status,
    r.status_faturamento,
    r.data_pagamento
  from cimento_core.recebiveis r
  left join cimento_core.formas_pagamento fp on fp.id = r.forma_pagamento_id
  left join cimento_core.contas_financeiras cf on cf.id = r.conta_financeira_id
  where (p_status is null or r.status = p_status)
    and (p_vendedor_id is null or r.vendedor_id = p_vendedor_id)
    and (p_vencimento_inicio is null or r.data_vencimento >= p_vencimento_inicio)
    and (p_vencimento_fim is null or r.data_vencimento <= p_vencimento_fim)
  order by r.data_vencimento asc nulls last, r.codigo_legado asc
  limit greatest(coalesce(p_limite, 500), 1)
  offset greatest(coalesce(p_offset, 0), 0)
$$;

-- 3.5 Histórico cronológico unificado por cliente (Aditivo E.1 + E.2: visitas + pesquisas).
create function cimento_core.consultar_historico_comercial_cliente(
  p_cliente_id uuid,
  p_data_inicio date default null,
  p_data_fim date default null
)
returns table (
  evento_tipo text,
  evento_id uuid,
  visita_id uuid,
  data_evento date,
  vendedor_nome text,
  cidade_nome text,
  resumo text,
  marca_nome text,
  concorrente_nome text,
  preco_coletado numeric(14, 4),
  volume_amostral numeric(14, 4),
  modalidade_compra text,
  status text,
  observacoes text
)
language sql
stable
set search_path = ''
as $$
  select
    'visita'::text as evento_tipo,
    v.id as evento_id,
    v.id as visita_id,
    v.data_visita as data_evento,
    coalesce(vd.nome, '') as vendedor_nome,
    coalesce(c.nome, '') as cidade_nome,
    ('Visita (' || v.tipo_contato || ')')::text as resumo,
    null::text as marca_nome,
    null::text as concorrente_nome,
    null::numeric(14, 4) as preco_coletado,
    null::numeric(14, 4) as volume_amostral,
    null::text as modalidade_compra,
    v.status,
    v.observacoes
  from cimento_core.visitas_comerciais v
  left join cimento_core.vendedores vd on vd.id = v.vendedor_id
  left join cimento_core.cidades c on c.id = v.cidade_id
  where v.cliente_id = p_cliente_id
    and (p_data_inicio is null or v.data_visita >= p_data_inicio)
    and (p_data_fim is null or v.data_visita <= p_data_fim)

  union all

  select
    'pesquisa_preco'::text as evento_tipo,
    pp.id as evento_id,
    pp.visita_id,
    pp.data_pesquisa as data_evento,
    coalesce(vd.nome, '') as vendedor_nome,
    coalesce(c.nome, pp.praca, '') as cidade_nome,
    coalesce(pr.nome, m.nome) as resumo,
    m.nome as marca_nome,
    co.nome as concorrente_nome,
    pp.preco_coletado,
    pp.volume_amostral,
    pp.modalidade_compra,
    pp.status_validacao as status,
    pp.observacoes
  from cimento_core.pesquisas_preco pp
  join cimento_core.marcas m on m.id = pp.marca_id
  join cimento_core.concorrentes co on co.id = pp.concorrente_id
  left join cimento_core.produtos pr on pr.id = pp.produto_id
  left join cimento_core.vendedores vd on vd.id = pp.vendedor_id
  left join cimento_core.cidades c on c.id = pp.cidade_id
  where pp.cliente_id = p_cliente_id
    and (p_data_inicio is null or pp.data_pesquisa >= p_data_inicio)
    and (p_data_fim is null or pp.data_pesquisa <= p_data_fim)

  order by data_evento desc, evento_tipo asc, evento_id asc
$$;

-- 3.6 Inteligência territorial e médias ponderadas regionais (Aditivo E.3 + E.4 + base Fábrica E.5).
-- Considera EXCLUSIVAMENTE cotações válidas (status_validacao = 'valida') e não expõe PII de clientes.
create function cimento_core.consultar_medias_pesquisa_preco_regional(
  p_data_inicio date default null,
  p_data_fim date default null,
  p_vendedor_id uuid default null,
  p_regiao_preco_id uuid default null,
  p_cidade_id uuid default null,
  p_marca_id uuid default null,
  p_produto_id uuid default null
)
returns table (
  regiao_preco_id uuid,
  regiao_nome text,
  cidade_id uuid,
  cidade_nome text,
  uf text,
  marca_id uuid,
  marca_nome text,
  produto_id uuid,
  produto_nome text,
  total_coletas bigint,
  volume_amostral_cidade numeric(14, 4),
  preco_medio_simples_cidade numeric(14, 4),
  preco_medio_ponderado_cidade numeric(14, 4),
  volume_amostral_regional numeric(14, 4),
  preco_medio_ponderado_regional numeric(14, 4)
)
language sql
stable
set search_path = ''
as $$
  with amostras_validas as (
    select
      rp.id as regiao_preco_id,
      coalesce(rp.nome, 'Sem região') as regiao_nome,
      c.id as cidade_id,
      coalesce(c.nome, nullif(btrim(pp.praca), ''), 'Nao informada') as cidade_nome,
      coalesce(c.uf::text, '') as uf,
      m.id as marca_id,
      m.nome as marca_nome,
      pr.id as produto_id,
      coalesce(pr.nome, '') as produto_nome,
      pp.preco_coletado,
      pp.volume_amostral
    from cimento_core.pesquisas_preco pp
    join cimento_core.marcas m on m.id = pp.marca_id
    left join cimento_core.produtos pr on pr.id = pp.produto_id
    left join cimento_core.cidades c on c.id = pp.cidade_id
    left join cimento_core.regioes_preco rp on rp.id = c.regiao_preco_id
    where pp.status_validacao = 'valida'
      and (p_data_inicio is null or pp.data_pesquisa >= p_data_inicio)
      and (p_data_fim is null or pp.data_pesquisa <= p_data_fim)
      and (p_vendedor_id is null or pp.vendedor_id = p_vendedor_id)
      and (p_regiao_preco_id is null or rp.id = p_regiao_preco_id)
      and (p_cidade_id is null or c.id = p_cidade_id)
      and (p_marca_id is null or m.id = p_marca_id)
      and (p_produto_id is null or pr.id = p_produto_id)
  ),
  por_cidade as (
    select
      regiao_preco_id,
      regiao_nome,
      cidade_id,
      cidade_nome,
      uf,
      marca_id,
      marca_nome,
      produto_id,
      produto_nome,
      count(*) as total_coletas,
      sum(volume_amostral)::numeric(14, 4) as volume_amostral_cidade,
      round(avg(preco_coletado)::numeric, 4)::numeric(14, 4) as preco_medio_simples_cidade,
      round(
        (sum(preco_coletado * volume_amostral) / nullif(sum(volume_amostral), 0))::numeric,
        4
      )::numeric(14, 4) as preco_medio_ponderado_cidade,
      sum(preco_coletado * volume_amostral) as soma_ponderada_cidade
    from amostras_validas
    group by
      regiao_preco_id,
      regiao_nome,
      cidade_id,
      cidade_nome,
      uf,
      marca_id,
      marca_nome,
      produto_id,
      produto_nome
  )
  select
    pc.regiao_preco_id,
    pc.regiao_nome,
    pc.cidade_id,
    pc.cidade_nome,
    pc.uf,
    pc.marca_id,
    pc.marca_nome,
    pc.produto_id,
    pc.produto_nome,
    pc.total_coletas,
    pc.volume_amostral_cidade,
    pc.preco_medio_simples_cidade,
    pc.preco_medio_ponderado_cidade,
    sum(pc.volume_amostral_cidade) over (
      partition by pc.regiao_preco_id, pc.marca_id, pc.produto_id
    )::numeric(14, 4) as volume_amostral_regional,
    round(
      (
        sum(pc.soma_ponderada_cidade) over (
          partition by pc.regiao_preco_id, pc.marca_id, pc.produto_id
        )
        / nullif(
          sum(pc.volume_amostral_cidade) over (
            partition by pc.regiao_preco_id, pc.marca_id, pc.produto_id
          ),
          0
        )
      )::numeric,
      4
    )::numeric(14, 4) as preco_medio_ponderado_regional
  from por_cidade pc
  order by pc.regiao_nome, pc.cidade_nome, pc.marca_nome, pc.produto_nome
$$;

revoke all on all functions in schema cimento_core from public, anon, authenticated;
