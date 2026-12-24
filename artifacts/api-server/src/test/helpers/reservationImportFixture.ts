// HTTP tests use in-memory reservation rows. The database suite exercises the
// actual transactional RPC, concurrent writers, replay and version conflicts.
export function reservationImportFixture(from:(table:string)=>any) {
  return async(name:string,{batch}:any)=>{
    if(name!=='trip_write_reservation_import')throw new Error('Unexpected reservation RPC: '+name);
    const rows=[];
    for(const {id,facts} of batch.changes){
      const table=from('trip_reservations');
      if(id){
        const {status,created_from,trip_id,user_id,...fields}=facts;
        rows.push((await table.update(fields).eq('id',id).select('*').single()).data);
      }else rows.push((await table.insert(facts).select('*').single()).data);
    }
    const updatedCount=batch.changes.filter((change:{id?:string})=>change.id).length;
    return {data:{reservations:rows.map(row=>({...row})),updatedCount,createdCount:rows.length-updatedCount,ambiguousReferences:batch.ambiguous,needsConfirmation:true},error:null};
  };
}
