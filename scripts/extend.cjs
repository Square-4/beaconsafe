const {allKeys,dep,sdk}=require('./keys.cjs');
const {rpc,TransactionBuilder,Operation,Keypair,SorobanDataBuilder,Networks,BASE_FEE}=sdk;
const secrets=require(require('path').join(__dirname,'../.secrets/testnet-keys.local.json'));
const EXTEND_TO=Number(process.argv[2]||1036800);
(async()=>{
  const s=new rpc.Server(dep.rpcUrl);
  const kp=Keypair.fromSecret(secrets.relayerSecret);
  const acct=await s.getAccount(kp.publicKey());
  const keys=allKeys().map(k=>k[1]);
  let tx=new TransactionBuilder(acct,{fee:BASE_FEE,networkPassphrase:Networks.TESTNET})
    .addOperation(Operation.extendFootprintTtl({extendTo:EXTEND_TO}))
    .setSorobanData(new SorobanDataBuilder().setReadOnly(keys).build())
    .setTimeout(120).build();
  tx=await s.prepareTransaction(tx);
  console.log('fee (stroops)',tx.fee);
  tx.sign(kp);
  const sent=await s.sendTransaction(tx); console.log('send',sent.status,sent.hash, sent.errorResult?JSON.stringify(sent.errorResult):'');
  if(sent.status==='ERROR') process.exit(1);
  for(let i=0;i<30;i++){ await new Promise(r=>setTimeout(r,2000)); const g=await s.getTransaction(sent.hash); if(g.status!=='NOT_FOUND'){console.log('result',g.status,'ledger',g.ledger);break;} }
})().catch(e=>{console.error('ERR',e.message||e);process.exit(1)});
