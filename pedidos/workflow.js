export let saleForm;
export let orderList;

// Contrato entre telas, configurado uma vez na composição do aplicativo.
export function configureDistribution({ form, orders }) {
  saleForm = form;
  orderList = orders;
}
