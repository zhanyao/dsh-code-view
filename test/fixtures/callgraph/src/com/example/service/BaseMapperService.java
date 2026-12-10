package com.example.service;

import com.example.mapper.CustomerUserMapper;
import com.example.mapper.OrderCrudMapper;
import com.example.model.CustomerUser;
import com.example.model.Order;

/** Calls mapper CRUD methods that only exist on BaseMapper. */
public class BaseMapperService {

  private final OrderCrudMapper orderCrudMapper;
  private final CustomerUserMapper customerUserMapper;

  public BaseMapperService(OrderCrudMapper orderCrudMapper, CustomerUserMapper customerUserMapper) {
    this.orderCrudMapper = orderCrudMapper;
    this.customerUserMapper = customerUserMapper;
  }

  public Order loadOrder(Long id) {
    return orderCrudMapper.selectById(id);
  }

  public CustomerUser loadUser(Long id) {
    return customerUserMapper.selectById(id);
  }
}
