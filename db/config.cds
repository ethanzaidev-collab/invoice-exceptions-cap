/** Settings an accounts-payable department keeps: company codes, tolerances, tax rates, who is who. */
namespace ap.config;

entity CompanyCodes {
  key CompanyCode       : String(4);
      CompanyCodeName   : String(25);
      Currency          : String(5) not null;
      /** A clerk may release a posting up to this gross amount. Above it an approver has to. */
      ClerkReleaseLimit : Decimal(14, 3) not null default 0;
}

/**
 * Upper tolerance limits for each company code. The keys PP, DQ, DW and BD are named after the tolerance keys
 * of Logistics Invoice Verification and work along the same lines; TX is this project's own.
 *
 *   PP  price variance            DQ  quantity variance
 *   DW  no goods receipt yet      BD  small difference between the total and its parts
 *   TX  rounding of the tax
 *
 * An empty limit means "do not check this one". A missing row means zero tolerance.
 */
entity ToleranceLimits {
  key CompanyCode   : String(4);
  key ToleranceKey  : String(2);
      AbsoluteLimit : Decimal(14, 3);
      PercentLimit  : Decimal(5, 2);
}

/** How many decimal places a unit is shown with. Quantities are stored with three, whatever the unit. */
entity UnitsOfMeasure {
  key UnitOfMeasure     : String(3);
      UnitOfMeasureName : String(30);
      DecimalPlaces     : Integer not null default 3;
}

entity TaxCodes {
  key TaxCode        : String(2);
      TaxCodeName    : String(50);
      TaxRatePercent : Decimal(5, 2) not null;
}

/**
 * Which ERP user a person signed in here is. Orders carry the ERP user of whoever created them, the sign-in
 * carries another name, usually a mail address. Somebody without a row cannot release anything, because nobody
 * could tell whether the order was their own.
 */
entity UserAssignments {
  key UserID  : String(255);
      ErpUser : String(12) not null;
}
