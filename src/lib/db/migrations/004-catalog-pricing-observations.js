import { TABLES, buildCreateTableSql } from "../schema.js";

export default {
  version: 4,
  name: "catalog-pricing-observations",
  up(db) {
    db.exec(buildCreateTableSql("catalogPricingObservations", TABLES.catalogPricingObservations));
  },
};
