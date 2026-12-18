(function(){
  var byId = document.querySelector('#condition_panel_confirmbut');
  var byFooterCls = document.querySelector('.conditionPanel-footer .el-button--success');
  var bySuccess = document.querySelector('.conditionPanel .el-button--success');
  return JSON.stringify({
    idHit: !!byId,
    idText: byId ? byId.innerText.trim() : '',
    idClass: byId ? String(byId.className) : '',
    footerClsHit: !!byFooterCls,
    footerClsText: byFooterCls ? byFooterCls.innerText.trim() : '',
    successHit: !!bySuccess,
    successText: bySuccess ? bySuccess.innerText.trim() : '',
    sameElement: (byId && byFooterCls && byId === byFooterCls),
    footerElementExists: !!document.querySelector('.conditionPanel-footer')
  });
})()
