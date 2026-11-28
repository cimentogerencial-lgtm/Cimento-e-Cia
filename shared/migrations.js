import { customerCityText } from "../clientes/clientes.js";
import { persistStateLocally } from "./firebase.js";
import { normalizeSearch, plainCustomerText } from "./format.js";
import { state } from "./state.js";

export function applyDefaultSellerCitiesIfNeeded() {
  const version = "seller-cities-edmilson-edson-2026-06-19-v2";
  if (state.defaultSellerCitiesVersion === version) return false;

  const rules = [
    {
      salesperson: "Edmilson",
      cities: [
        "Aguanil",
        "Boa Esperanca",
        "Bom Sucesso",
        "Campo Belo",
        "Cana Verde",
        "Candeias",
        "Carrancas",
        "Coqueiral",
        "Cristais",
        "Ibituruna",
        "Ijaci",
        "Ilicinea",
        "Ingai",
        "Itumirim",
        "Itutinga",
        "Lavras",
        "Luminarias",
        "Nepomuceno",
        "Perdoes",
        "Ribeirao Vermelho",
        "Santana da Vargem",
        "Santana do Jacare",
        "Santo Antonio do Amparo",
        "Tres Pontas",
        "Alpinopolis",
        "Arceburgo",
        "Bom Jesus da Penha",
        "Cabo Verde",
        "Capetinga",
        "Capitolio",
        "Carmo do Rio Claro",
        "Cassia",
        "Claraval",
        "Delfinopolis",
        "Doresopolis",
        "Fortaleza de Minas",
        "Guape",
        "Guaranesia",
        "Guaxupe",
        "Ibiraci",
        "Itamogi",
        "Itau de Minas",
        "Jacui",
        "Juruaia",
        "Monte Belo",
        "Monte Santo de Minas",
        "Muzambinho",
        "Nova Resende",
        "Passos",
        "Piumhi",
        "Pratapolis",
        "Sao Joao Batista do Gloria",
        "Sao Jose da Barra",
        "Sao Pedro da Uniao",
        "Sao Roque de Minas",
        "Sao Sebastiao do Paraiso",
        "Sao Tomas de Aquino",
        "Vargem Bonita",
      ],
    },
    {
      salesperson: "Edson",
      cities: [
        "Abaete",
        "Biquinhas",
        "Bom Despacho",
        "Cedro do Abaete",
        "Dores do Indaia",
        "Estrela do Indaia",
        "Luz",
        "Martinho Campos",
        "Moema",
        "Morada Nova de Minas",
        "Paineiras",
        "Pompeu",
        "Quartel Geral",
        "Serra da Saudade",
        "Arcos",
        "Bonfim",
        "Carmo da Mata",
        "Carmopolis de Minas",
        "Claudio",
        "Crucilandia",
        "Itaguara",
        "Itapecerica",
        "Itatiaiucu",
        "Japaraiba",
        "Lagoa da Prata",
        "Oliveira",
        "Passa Tempo",
        "Pedra do Indaia",
        "Piedade dos Gerais",
        "Piracema",
        "Rio Manso",
        "Santo Antonio do Monte",
        "Sao Francisco de Paula",
      ],
    },
  ];

  rules.forEach((group) => {
    const salesperson =
      state.salespeople.find(
        (seller) =>
          normalizeSearch(seller) === normalizeSearch(group.salesperson),
      ) || group.salesperson;
    group.cities.forEach((city) => {
      const cleanCity = plainCustomerText(city);
      const existing = state.sellerCities.find(
        (rule) =>
          normalizeSearch(rule.city) === normalizeSearch(cleanCity) &&
          normalizeSearch(rule.uf || "MG") === "mg",
      );
      if (existing) {
        existing.city = cleanCity;
        existing.uf = "MG";
        existing.salesperson = salesperson;
        return;
      }
      state.sellerCities.push({
        id: `cidade-${Date.now()}-${state.sellerCities.length}`,
        city: cleanCity,
        uf: "MG",
        salesperson,
      });
    });
  });

  state.defaultSellerCitiesVersion = version;
  persistStateLocally();
  return true;
}

export function restoreDouglasSellerCitiesFromCustomers() {
  const version = "seller-cities-douglas-from-customers-2026-07-01-v1";
  if (state.douglasSellerCitiesVersion === version) return false;
  const douglas = state.salespeople.find(
    (seller) => normalizeSearch(seller) === "douglas",
  );
  if (!douglas) return false;
  let added = 0;
  state.customers.forEach((customer) => {
    if (normalizeSearch(customer.salesperson) !== "douglas") return;
    const cleanCity = plainCustomerText(customerCityText(customer));
    if (!cleanCity || cleanCity === "-") return;
    const cleanUf =
      plainCustomerText(customer.uf || "MG").toUpperCase() || "MG";
    const exists = state.sellerCities.some(
      (rule) =>
        normalizeSearch(rule.city) === normalizeSearch(cleanCity) &&
        normalizeSearch(rule.uf || "MG") === normalizeSearch(cleanUf),
    );
    if (exists) return;
    state.sellerCities.push({
      id: `cidade-douglas-${Date.now()}-${state.sellerCities.length}`,
      city: cleanCity,
      uf: cleanUf,
      salesperson: douglas,
    });
    added += 1;
  });
  state.douglasSellerCitiesVersion = version;
  if (added) persistStateLocally();
  return added > 0;
}
