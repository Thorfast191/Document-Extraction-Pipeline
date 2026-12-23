# Sample invoices

## In use

The 11 PDFs in `fixtures/invoices/` come from [invoice2data](https://github.com/invoice-x/invoice2data)
(`tests/compare`, MIT licence). They were looked at while building, so they are never held back.

## Proposed, not downloaded yet

40 files, 7.7 MB in total, from the [ZUGFeRD corpus](https://github.com/ZUGFeRD/corpus) (Apache-2.0
licence, checked 2026-12-23). That makes 51, of which about 2 in 5 of the new ones are held back.

What this set does not show: these are clean, made-up, mostly German and some French PDFs. Several share a
layout. There are no phone photos, no scans and no invoices from Bangladesh. So results on them say
little about your customers.

**Better: add your own.** Put 10 or more invoices you may use in `private-samples/`. Git ignores that
folder, and they are never sent to a hosted AI service unless `HOSTED_AI_DOCUMENTS=all`.

Not proposed: a real Hetzner invoice in the corpus, because it may name a private person, and the
[FATURA](https://zenodo.org/records/10371464) set (CC BY 4.0), because it is a 691 MB download of
computer-generated pictures.

- `XML-Rechnung/FX/EN16931_1_Teilrechnung.pdf`
- `XML-Rechnung/FX/EN16931_2_Teilrechnung.pdf`
- `XML-Rechnung/FX/EN16931_AbweichenderZahlungsempf.pdf`
- `XML-Rechnung/FX/EN16931_Betriebskostenabrechnung.pdf`
- `XML-Rechnung/FX/EN16931_Einfach.pdf`
- `XML-Rechnung/FX/EN16931_Einfach_DueDate.pdf`
- `XML-Rechnung/FX/EN16931_Einfach_negativePaymentDue.pdf`
- `XML-Rechnung/FX/EN16931_Elektron.pdf`
- `XML-Rechnung/FX/EN16931_ElektronischeAdresse.pdf`
- `XML-Rechnung/FX/EN16931_Gutschrift.pdf`
- `XML-Rechnung/FX/EN16931_Haftpflichtversicherung_Versicherungssteuer.pdf`
- `XML-Rechnung/FX/EN16931_Innergemeinschaftliche_Lieferungen.pdf`
- `XML-Rechnung/FX/EN16931_Kraftfahrversicherung_Bruttopreise.pdf`
- `XML-Rechnung/FX/EN16931_Miete.pdf`
- `XML-Rechnung/FX/EN16931_OEPNV.pdf`
- `XML-Rechnung/FX/EN16931_Physiotherapeut.pdf`
- `XML-Rechnung/FX/EN16931_Rabatte.pdf`
- `XML-Rechnung/FX/EN16931_RechnungsUebertragung.pdf`
- `XML-Rechnung/FX/EN16931_Rechnungskorrektur.pdf`
- `XML-Rechnung/FX/EN16931_Reisekostenabrechnung.pdf`
- `XML-Rechnung/FX/EN16931_SEPA_Prenotification.pdf`
- `XML-Rechnung/FX/EN16931_Sachversicherung_berechneter_Steuersatz.pdf`
- `ZUGFeRDv1/correct/4s4u/additional-data-sample-1.pdf`
- `ZUGFeRDv1/correct/Konik/acme_invoice-42_ZUGFeRD.pdf`
- `ZUGFeRDv1/correct/Mustangproject/MustangGnuaccountingBeispielRE-20140519_499.pdf`
- `ZUGFeRDv1/correct/Mustangproject/MustangGnuaccountingBeispielRE-20150613_503.pdf`
- `ZUGFeRDv1/correct/Mustangproject/MustangGnuaccountingBeispielRE-20170509_505.pdf`
- `ZUGFeRDv2/correct/Mustangproject/MustangGnuaccountingBeispielRE-20190610_507.pdf`
- `ZUGFeRDv2/correct/Mustangproject/MustangGnuaccountingBeispielRE-20201121_508.pdf`
- `ZUGFeRDv1/correct/Intarsys/ZUGFeRD_1p0_EXTENDED_Kostenrechnung.pdf`
- `ZUGFeRDv1/correct/Intarsys/ZUGFeRD_1p0_EXTENDED_Warenrechnung.pdf`
- `ZUGFeRDv2/correct/FNFE-factur-x-examples/Avoir_FR_type381_BASIC.pdf`
- `ZUGFeRDv2/correct/FNFE-factur-x-examples/Facture_DOM_BASICWL.pdf`
- `ZUGFeRDv2/correct/FNFE-factur-x-examples/Facture_FR_BASICWL.pdf`
- `ZUGFeRDv2/correct/FNFE-factur-x-examples/Facture_UE_BASICWL.pdf`
- `ZUGFeRDv2/correct/PHP_@gpFacturX/sample_inofficial_20190125_atgp_factur-x_v_1_0.pdf`
- `ZUGFeRDv2/correct/intarsys/EXTENDED/zugferd_2p0_EXTENDED_Fremdwaehrung.pdf`
- `ZUGFeRDv2/correct/intarsys/EXTENDED/zugferd_2p0_EXTENDED_InnergemeinschLieferungMehrereBestellungen.pdf`
- `ZUGFeRDv2/correct/intarsys/BASIC/zugferd_2p0_BASIC_Taxifahrt.pdf`
- `ZUGFeRDv2/correct/intarsys/MINIMUM/zugferd_2p0_MINIMUM.pdf`
