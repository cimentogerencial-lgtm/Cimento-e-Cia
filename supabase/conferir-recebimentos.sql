-- Conferência administrativa. Uma linha por título, mesmo quando há dois avisos.
-- Não modifica contas ou pagamentos. Mantenha o resultado fora do repositório.
select r.codigo_legado as titulo, r.pedido_codigo as pedido, r.parcela,
       r.data_pagamento, r.forma_pagamento_nome, r.valor as valor_parcela,
       r.valor_pago, r.valor_pago_original, d.diferenca,
       r.valor_pago > 0 and r.conta_financeira_id is null as sem_conta,
       d.titulo is not null as revisar_importacao
from cimento_core.recebiveis r
left join cimento_core.divergencias_pagamentos d on d.titulo = r.codigo_legado
where (r.valor_pago > 0 and r.conta_financeira_id is null) or d.titulo is not null
order by r.data_pagamento nulls last, r.codigo_legado;
