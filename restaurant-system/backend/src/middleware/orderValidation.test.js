const test = require("node:test");
const assert = require("node:assert/strict");
const {
  validateOrderCreation,
  validateOrderApprovalRequest,
  validateOrderItemIdParam,
  validateOrderItemQuantity,
} = require("./validation");

const validate = (body) => {
  const req = { body };
  return new Promise((resolve) => {
    validateOrderCreation(req, {}, (error) => resolve({ req, error }));
  });
};

const validateApprovalRequest = (body) => {
  const req = { body };
  return new Promise((resolve) => {
    validateOrderApprovalRequest(req, {}, (error) => resolve({ req, error }));
  });
};

test("order validation keeps modifier IDs and discards client-supplied prices and labels", async () => {
  const { req, error } = await validate({
    table_id: 1,
    items: [{
      menu_item_id: 10,
      quantity: 1,
      options: [{
        groupId: 2,
        optionId: 3,
        groupName: "Forged group",
        optionLabel: "Forged option",
        priceDelta: -1000
      }]
    }]
  });

  assert.equal(error, undefined);
  assert.deepEqual(req.body.items[0].options, [{ groupId: 2, optionId: 3 }]);
});

test("order validation rejects malformed and duplicate modifier selections", async () => {
  const malformed = await validate({
    table_id: 1,
    items: [{ menu_item_id: 10, quantity: 1, options: [{ groupId: 2, optionId: "invalid" }] }]
  });
  assert.equal(malformed.error?.statusCode, 400);

  const duplicate = await validate({
    table_id: 1,
    items: [{
      menu_item_id: 10,
      quantity: 1,
      options: [{ groupId: 2, optionId: 3 }, { groupId: 2, optionId: 3 }]
    }]
  });
  assert.equal(duplicate.error?.statusCode, 400);
});

test("order validation rejects unsupported order types", async () => {
  const { error } = await validate({
    table_id: 1,
    order_type: "FREE",
    items: [{ menu_item_id: 10, quantity: 1 }]
  });

  test("exceptional order requests allow a bounded quantity above the normal order limit only", async () => {
    const normalOrder = await validate({
      table_id: 1,
      items: [{ menu_item_id: 10, quantity: 100 }],
    });
    assert.equal(normalOrder.error?.statusCode, 400);

    const validApproval = await validateApprovalRequest({
      table_id: 1,
      items: [{ menu_item_id: 10, quantity: 1000 }],
    });
    assert.equal(validApproval.error, undefined);
    assert.equal(validApproval.req.body.items[0].quantity, 1000);

    const oversizedApproval = await validateApprovalRequest({
      table_id: 1,
      items: [{ menu_item_id: 10, quantity: 1001 }],
    });
    assert.equal(oversizedApproval.error?.statusCode, 400);
  });

  assert.equal(error?.statusCode, 400);
});

test("counter item quantity validation accepts removal and requires employee attribution", async () => {
  const req = {
    params: { orderItemId: "4" },
    body: { quantity: 0, employee_id: "staff-1", employee_name: "Staff" },
  };
  let error;
  validateOrderItemIdParam(req, {}, (value) => { error = value; });
  validateOrderItemQuantity(req, {}, (value) => { error = value; });

  assert.equal(error, undefined);
  assert.equal(req.params.orderItemId, "4");
  assert.deepEqual(req.body, { quantity: 0, employee_id: "staff-1", employee_name: "Staff" });

  const missingQuantity = { body: { employee_id: "staff-1", employee_name: "Staff" } };
  validateOrderItemQuantity(missingQuantity, {}, (value) => { error = value; });
  assert.equal(error?.statusCode, 400);
});
