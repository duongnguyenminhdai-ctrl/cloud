const stateMachine = require('../src/services/deliveryStateMachine');

describe('Delivery Service - Step 2 Database Isolation Suite', () => {
  it('deliveryStateMachine không còn export hoặc chứa hàm ghi chéo updateOrderDirectly sang order_db', () => {
    expect(stateMachine.updateOrderDirectly).toBeUndefined();
  });
});
