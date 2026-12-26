export const plan={
  change:"试点交接清单",scope:"仅同类交付订单",source:"合成台账与工时单",
  beforeFrom:"2024-01-01",beforeTo:"2024-01-14",afterFrom:"2024-01-15",afterTo:"2024-01-28",
  main:{name:"返工率",kind:"rate",totalLabel:"发生返工的订单",nLabel:"全部订单",unit:"%",direction:"lte",target:"5"},
  guard:{name:"每单核对时间",kind:"mean",totalLabel:"核对分钟数",nLabel:"全部订单",unit:"分钟/单",direction:"lte",target:"8.5"}
};
export const records={
  before:{source:"合成台账第一期",main:{total:"10",n:"100"},guard:{total:"850",n:"100"}},
  after:{source:"合成台账第二期",main:{total:"5",n:"100"},guard:{total:"850.0001",n:"100"}}
};
export const review={scope:"same",timing:"same",source:"same",exception:"有一单仍需折返",alternative:"同期增加了人员",next:"抽查其他订单"};
