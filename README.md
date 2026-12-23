# Dynamic_motorIntegration_withAI


ROYAL :

Command:

node scripts/royal.mjs                                    # data/motor-data.xlsx
node scripts/royal.mjs ~/Documents/motor-data.xlsx        # unga local Excel
node scripts/royal.mjs ~/Documents/motor-data.xlsx --reg=TN76AH0190   # oru vehicle mattum

File	Velai
flows/royal.js	- Manager: mela sonna steps-ah varisaiyaa koopidum
flows/royalProposal.js	- Page-la type / click pannum: KYC form, eKYC tab, proposer, nominee, OTP
flows/proposalData.js	- Excel-la irundhu data padichu, format check pannum
scripts/check-proposal.mjs	- Run-ku munnadi Excel rows sariyaa nu check pannum
scripts/royal.mjs	- Neenga terminal-la run panra command



Edhai eppo maathanum
Vera customer data → Excel mattum, code vendaam
Royal form-la field maarina / pudhusaa vandha → royalProposal.js
Pudhu Excel column venumna → proposalData.js
royal.js-ah maatha thevai romba kammi



